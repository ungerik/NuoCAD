// What every shim function shares. SPDX-License-Identifier: MIT OR Apache-2.0
#pragma once

#include "nk.h"

#include <Message_ProgressIndicator.hxx>
#include <Standard_Handle.hxx>
#include <TopoDS_Shape.hxx>
#include <string>
#include <type_traits>
#include <vector>

namespace nk {

/// Counts the objects the shim has handed out and not freed yet: each kind has one, `counted`, as its last
/// member, or NK_FREE does not compile.
struct Counted {
  static uint32_t live;
  Counted() { live++; }
  Counted(const Counted&) { live++; }
  Counted& operator=(const Counted&) = default;
  ~Counted() { live--; }
};

} // namespace nk

struct nk_shape {
  TopoDS_Shape shape;
  nk::Counted counted{};
};

struct nk_shapes {
  std::vector<nk_shape*> items;
  nk::Counted counted{};
  ~nk_shapes() {
    for (nk_shape* s : items) delete s;
  }
  void add(const TopoDS_Shape& s) { items.push_back(new nk_shape{s}); }
};

namespace nk {

/// Names the step of the recipe that runs now, for the debug record.
void step(const char* name);

/// Writes the name of the function that starts into the debug area.
void enter(const char* function);

/// Records the exception being handled and answers its result code. Call it in a `catch (...)`.
int caught(const char* function) noexcept;

/// OCCT built nothing, and said so without an exception: the shim's own sentence.
struct NotBuilt {
  const char* sentence;
};

/// What an algorithm says is at fault, with the parts it names.
struct Alert {
  std::string code;
  std::vector<TopoDS_Shape> parts;
};
/// Those of the algorithm that ran last. One that starts clears them.
std::vector<Alert>& alerts();

/// The indicator that ends a running algorithm at the deadline. OCCT asks it at points of its own choosing.
Handle(Message_ProgressIndicator) indicator();

/// Whether the deadline ended the algorithm that ran last. Throws `Stopped` then.
struct Stopped {};
void check_stopped();

/// Throws `Stopped` once the deadline has passed.
void in_time();

/// Runs one recipe, unless the deadline has passed: what OCCT has no place to stop in ends with the call it is in. Nothing
/// it throws gets past here.
template <class Recipe>
int guarded(const char* function, Recipe&& recipe) noexcept {
  try {
    enter(function);
    in_time();
    recipe();
    return NK_OK;
  } catch (...) {
    return caught(function);
  }
}

} // namespace nk

/// What frees a kind of object that the shim hands out.
#define NK_FREE(kind)                                                                                  \
  void kind##_free(kind* made) {                                                                       \
    static_assert(std::is_same_v<decltype(kind::counted), nk::Counted>, "it is not counted");          \
    delete made;                                                                                       \
  }

#define NK_RECIPE(...) return nk::guarded(__func__, [&]() __VA_ARGS__)
