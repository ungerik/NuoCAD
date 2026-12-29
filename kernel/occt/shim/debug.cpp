// Errors, the debug area, the deadline and memory. SPDX-License-Identifier: MIT OR Apache-2.0
#include "guard.hxx"

#include <Message.hxx>
#include <Message_Messenger.hxx>
#include <Message_Printer.hxx>
#include <Standard_Failure.hxx>
#include <Standard_OutOfMemory.hxx>
#include <TCollection_AsciiString.hxx>

#include <cstring>
#include <cxxabi.h>
#include <emscripten/emscripten.h>
#include <emscripten/heap.h>
#include <malloc.h>
#include <memory>
#include <new>
#include <string>
#include <unistd.h>

uint32_t nk::Counted::live = 0;

namespace {

// The area JavaScript reads (src/kernel/client/debugRecord.ts knows this layout). It has to make sense after a trap at
// any instruction: a slot's check value is written last, so a slot that was being written shows as damaged.
constexpr uint32_t MAGIC = 0x524b554e; // "NUKR"
constexpr uint32_t VERSION = 1;
constexpr uint32_t SLOTS = 128;
constexpr uint32_t TEXT = 240;

struct Slot {
  uint32_t order;  // from 1; 0 for a slot never used
  uint32_t length; // of the text, in bytes
  uint32_t repeats;
  uint32_t check;
  char text[TEXT];
};

// Two rings, because a fillet calls the shim tens of thousands of times: the calls would push out what the operation
// said about itself.
struct Area {
  uint32_t magic;
  uint32_t version;
  uint32_t slots;
  uint32_t slot_size;
  Slot notes[SLOTS];
  Slot calls[SLOTS];
};

Area area = {MAGIC, VERSION, SLOTS, sizeof(Slot), {}, {}};
uint32_t notes_written = 0;
uint32_t calls_written = 0;
const char* last_call = nullptr;

uint32_t check_of(const Slot& s) {
  uint32_t h = 2166136261u;
  auto eat = [&h](const void* data, uint32_t n) {
    for (uint32_t i = 0; i < n; i++) h = (h ^ static_cast<const uint8_t*>(data)[i]) * 16777619u;
  };
  eat(&s.order, 4), eat(&s.length, 4), eat(&s.repeats, 4), eat(s.text, s.length);
  return h;
}

void write(Slot (&ring)[SLOTS], uint32_t& written, const char* text, uint32_t length) {
  Slot& s = ring[written % SLOTS];
  s.check = 0;
  s.order = ++written;
  // A long text is cut between two characters of UTF-8, never inside one.
  if (length > TEXT) {
    length = TEXT;
    while (length && (static_cast<uint8_t>(text[length]) & 0xc0) == 0x80) length--;
  }
  s.length = length;
  s.repeats = 1;
  std::memcpy(s.text, text, length);
  s.check = check_of(s);
}

// What OCCT wrote, kept for the answer: the first of it, for one fault can repeat itself without end.
constexpr size_t MOST_MESSAGES = 4000;
std::string messages;

std::string error_class, error_message;
const char* error_function = "";
const char* error_step = "";
const char* current_step = "";

double deadline = 0;
uint32_t questions = 0;
bool stopped = false;

bool passed() {
  if (deadline <= 0) return false;
  questions++;
  if (!stopped && emscripten_get_now() >= deadline) stopped = true;
  return stopped;
}

class Deadline : public Message_ProgressIndicator {
  DEFINE_STANDARD_RTTI_INLINE(Deadline, Message_ProgressIndicator)
protected:
  bool UserBreak() override { return passed(); }
  void Show(const Message_ProgressScope&, const bool) override {}
};

class ToDebugArea : public Message_Printer {
  DEFINE_STANDARD_RTTI_INLINE(ToDebugArea, Message_Printer)
protected:
  void send(const TCollection_AsciiString& text, const Message_Gravity gravity) const override {
    if (gravity < Message_Warning) return;
    TCollection_AsciiString line = TCollection_AsciiString("occt ") + text;
    write(area.notes, notes_written, line.ToCString(), line.Length());
    if (messages.size() < MOST_MESSAGES) messages += (messages.empty() ? "" : "\n") + std::string(text.ToCString());
  }
};

std::string readable(const char* mangled) {
  int status = 0;
  char* name = abi::__cxa_demangle(mangled, nullptr, nullptr, &status);
  std::string out = status == 0 && name ? name : mangled;
  std::free(name);
  return out;
}

int record(const char* function, int code, std::string kind, std::string message) {
  error_class = std::move(kind);
  error_message = std::move(message);
  error_function = function;
  error_step = current_step;
  return code;
}

int recorded(const char* function) {
  try {
    throw;
  } catch (const nk::NotBuilt& e) {
    return record(function, NK_NOT_BUILT, "", e.sentence);
  } catch (const nk::Stopped&) {
    return record(function, NK_STOPPED, "", "stopped at the deadline");
  } catch (const Standard_OutOfMemory& e) {
    return record(function, NK_NO_MEMORY, readable(typeid(e).name()), e.what());
  } catch (const std::bad_alloc& e) {
    return record(function, NK_NO_MEMORY, readable(typeid(e).name()), e.what());
  } catch (const Standard_Failure& e) {
    // An algorithm that was asked to stop can fail over what it left out.
    if (stopped) return record(function, NK_STOPPED, readable(typeid(e).name()), e.what());
    return record(function, NK_FAILED, readable(typeid(e).name()), e.what());
  } catch (const std::exception& e) {
    return record(function, NK_FOREIGN, readable(typeid(e).name()), e.what());
  } catch (...) {
    return record(function, NK_FOREIGN, "", "an exception of no known class");
  }
}

} // namespace

namespace nk {

void step(const char* name) { current_step = name; }

void enter(const char* function) {
  current_step = "";
  // The same call many times in a row takes one slot. `__func__` is one address per function.
  if (function == last_call && calls_written) {
    Slot& s = area.calls[(calls_written - 1) % SLOTS];
    s.repeats++;
    s.check = check_of(s);
    return;
  }
  last_call = function;
  write(area.calls, calls_written, function, static_cast<uint32_t>(std::strlen(function)));
}

int caught(const char* function) noexcept {
  try {
    return recorded(function);
  } catch (...) {
    // Not even the sentence could be allocated. What an earlier failure left must not stand for this one, and a text this
    // short needs no memory of its own.
    error_class.clear();
    error_message = "no memory";
    error_function = function;
    error_step = current_step;
    return NK_NO_MEMORY;
  }
}

void in_time() {
  if (passed()) throw Stopped{};
}

std::vector<Alert>& alerts() {
  static std::vector<Alert> all;
  return all;
}

Handle(Message_ProgressIndicator) indicator() {
  static const Handle(Message_ProgressIndicator) one = new Deadline();
  return one;
}

void check_stopped() {
  if (stopped) throw Stopped();
}

} // namespace nk

extern "C" {

const char* nk_error_class(void) { return error_class.c_str(); }
const char* nk_error_message(void) { return error_message.c_str(); }
const char* nk_error_function(void) { return error_function; }
const char* nk_error_step(void) { return error_step; }

int nk_start(void) {
  NK_RECIPE({
    const Handle(Message_Messenger)& messenger = Message::DefaultMessenger();
    messenger->ChangePrinters().Clear();
    messenger->AddPrinter(new ToDebugArea());
  });
}

const char* nk_messages(void) { return messages.c_str(); }

void nk_note(const char* text, uint32_t length) { write(area.notes, notes_written, text, length); }

void nk_debug_clear(void) {
  // The check values are what a reader goes by.
  for (uint32_t i = 0; i < SLOTS; i++) area.notes[i].order = area.calls[i].order = 0;
  notes_written = calls_written = 0;
  last_call = nullptr;
  messages.clear();
  nk::alerts().clear();
}

uint32_t nk_alerts_count(void) { return static_cast<uint32_t>(nk::alerts().size()); }
const char* nk_alert_code(uint32_t at) { return nk::alerts().at(at).code.c_str(); }
int nk_alert_parts(uint32_t at, nk_shapes** out) {
  NK_RECIPE({
    auto list = std::make_unique<nk_shapes>();
    for (const TopoDS_Shape& s : nk::alerts().at(at).parts) list->add(s);
    *out = list.release();
  });
}
void nk_alerts_clear(void) { nk::alerts().clear(); }

const uint8_t* nk_debug_area(void) { return reinterpret_cast<const uint8_t*>(&area); }
uint32_t nk_debug_length(void) { return sizeof(Area); }

void nk_deadline(double at) {
  deadline = at;
  questions = 0;
  stopped = false;
}
double nk_now(void) { return emscripten_get_now(); }
uint32_t nk_stop_questions(void) { return questions; }

/* mimalloc has none, and OCCT's OSD_MemInfo asks for one. It counts what was ever taken from the instance's memory;
   an allocator with a count of its own replaces it. */
__attribute__((weak)) struct mallinfo mallinfo(void) {
  struct mallinfo info = {};
  info.uordblks = static_cast<int>(reinterpret_cast<uintptr_t>(sbrk(0)));
  return info;
}

double nk_memory_size(void) { return static_cast<double>(emscripten_get_heap_size()); }
uint32_t nk_live_objects(void) { return nk::Counted::live; }
double nk_memory_used(void) { return static_cast<double>(static_cast<uint32_t>(mallinfo().uordblks)); }

int nk_trap(void) {
  nk::enter(__func__);
  __builtin_trap();
}

} // extern "C"
