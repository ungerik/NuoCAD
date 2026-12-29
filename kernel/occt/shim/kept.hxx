// What is written into memory. SPDX-License-Identifier: MIT OR Apache-2.0
#pragma once

#include "guard.hxx"

#include <ios>
#include <streambuf>
#include <string>

struct nk_bytes {
  std::string data;
  nk::Counted counted{};
};

namespace nk {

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

} // namespace nk
