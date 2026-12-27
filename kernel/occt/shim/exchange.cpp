// Shapes as bytes, and STEP files. SPDX-License-Identifier: MIT OR Apache-2.0
#include "guard.hxx"

#include <BinTools.hxx>
#include <STEPControl_Reader.hxx>
#include <istream>
#include <ostream>
#include <streambuf>
#include <string>

struct nk_bytes {
  std::string data;
};

namespace {

/// The caller's bytes as a stream, read where they are.
class Bytes : public std::streambuf {
public:
  Bytes(const uint8_t* data, uint32_t length) {
    char* start = const_cast<char*>(reinterpret_cast<const char*>(data));
    setg(start, start, start + length);
  }

protected:
  pos_type seekoff(off_type by, std::ios_base::seekdir from, std::ios_base::openmode) override {
    char* base = from == std::ios_base::beg ? eback() : from == std::ios_base::cur ? gptr() : egptr();
    if (base + by < eback() || base + by > egptr()) return pos_type(off_type(-1));
    setg(eback(), base + by, egptr());
    return pos_type(gptr() - eback());
  }
  pos_type seekpos(pos_type at, std::ios_base::openmode mode) override { return seekoff(off_type(at), std::ios_base::beg, mode); }
};

/// A stream that keeps what is written.
class Kept : public std::streambuf {
public:
  std::string data;

protected:
  int_type overflow(int_type c) override {
    if (c != traits_type::eof()) data.push_back(static_cast<char>(c));
    return traits_type::not_eof(c);
  }
  std::streamsize xsputn(const char* from, std::streamsize n) override {
    data.append(from, static_cast<size_t>(n));
    return n;
  }
  // The writer asks how far it is, for the places of shapes it has written.
  pos_type seekoff(off_type by, std::ios_base::seekdir, std::ios_base::openmode) override {
    return by == 0 ? pos_type(static_cast<off_type>(data.size())) : pos_type(off_type(-1));
  }
};

} // namespace

extern "C" {

const uint8_t* nk_bytes_data(const nk_bytes* bytes, uint32_t* length) {
  *length = static_cast<uint32_t>(bytes->data.size());
  return reinterpret_cast<const uint8_t*>(bytes->data.data());
}
void nk_bytes_free(nk_bytes* bytes) { delete bytes; }

int nk_write(const nk_shape* shape, nk_bytes** out) {
  NK_RECIPE({
    Kept kept;
    std::ostream stream(&kept);
    BinTools::Write(shape->shape, stream, false, false, BinTools_FormatVersion_VERSION_4);
    if (!stream.good()) throw nk::NotBuilt{"OCCT could not write the body"};
    *out = new nk_bytes{std::move(kept.data)};
  });
}

int nk_read(const uint8_t* data, uint32_t length, nk_shape** out) {
  NK_RECIPE({
    Bytes bytes(data, length);
    std::istream stream(&bytes);
    auto made = std::make_unique<nk_shape>();
    BinTools::Read(made->shape, stream);
    if (made->shape.IsNull()) throw nk::NotBuilt{"the bytes are no body"};
    *out = made.release();
  });
}

int nk_step_read(const uint8_t* data, uint32_t length, nk_shapes** out) {
  NK_RECIPE({
    Bytes bytes(data, length);
    std::istream stream(&bytes);
    STEPControl_Reader reader;
    nk::step("read");
    if (reader.ReadStream("file.step", stream) != IFSelect_RetDone) throw nk::NotBuilt{"OCCT could not read the STEP file"};
    nk::step("transfer");
    reader.TransferRoots(nk::indicator()->Start());
    nk::check_stopped();
    auto list = std::make_unique<nk_shapes>();
    for (int i = 1; i <= reader.NbShapes(); i++) list->add(reader.Shape(i));
    *out = list.release();
  });
}

} // extern "C"
