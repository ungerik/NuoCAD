//! Bulk data, which crosses beside the JSON text: the text says `{"buffer": <n>}` where the n-th buffer belongs.

use serde::de::Error as _;
use serde::ser::SerializeStruct;
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use std::cell::RefCell;

/// A buffer on its way out.
#[derive(Clone, Debug, PartialEq)]
pub enum Buffer {
    F32(Vec<f32>),
    F64(Vec<f64>),
    U32(Vec<u32>),
    U8(Vec<u8>),
}

thread_local! {
    static OUT: RefCell<Vec<Buffer>> = const { RefCell::new(Vec::new()) };
    static IN: RefCell<Vec<Option<Vec<u8>>>> = const { RefCell::new(Vec::new()) };
}

/// The buffers that writing the last answer as JSON left beside it.
pub fn take_out() -> Vec<Buffer> {
    OUT.take()
}

/// The first of them that holds a number which is not finite.
pub(crate) fn broken_buffer() -> Option<usize> {
    let broken = |b: &Buffer| match b {
        Buffer::F32(x) => x.iter().any(|x| !x.is_finite()),
        Buffer::F64(x) => x.iter().any(|x| !x.is_finite()),
        Buffer::U32(_) | Buffer::U8(_) => false,
    };
    OUT.with_borrow(|all| all.iter().position(broken))
}

/// The buffers that come with the request read next.
pub fn put_in(buffers: Vec<Vec<u8>>) {
    IN.set(buffers.into_iter().map(Some).collect());
}

#[derive(Deserialize)]
struct Place {
    buffer: usize,
}

fn place<S: Serializer>(to: S, buffer: Buffer) -> Result<S::Ok, S::Error> {
    let at = OUT.with_borrow_mut(|out| {
        out.push(buffer);
        out.len() - 1
    });
    let mut s = to.serialize_struct("Place", 1)?;
    s.serialize_field("buffer", &at)?;
    s.end()
}

macro_rules! numbers {
    ($name:ident, $item:ty, $variant:ident, $ts:literal, $doc:literal) => {
        #[doc = $doc]
        #[derive(Clone, Debug, Default, PartialEq)]
        #[cfg_attr(feature = "ts", derive(ts_rs::TS))]
        #[cfg_attr(feature = "ts", ts(type = $ts))]
        pub struct $name(pub Vec<$item>);

        impl Serialize for $name {
            fn serialize<S: Serializer>(&self, to: S) -> Result<S::Ok, S::Error> {
                place(to, Buffer::$variant(self.0.clone()))
            }
        }

        impl<'de> Deserialize<'de> for $name {
            fn deserialize<D: Deserializer<'de>>(from: D) -> Result<Self, D::Error> {
                const SIZE: usize = size_of::<$item>();
                let at = Place::deserialize(from)?.buffer;
                let bytes = IN.with_borrow_mut(|all| all.get_mut(at).and_then(Option::take));
                let bytes = bytes.ok_or_else(|| D::Error::custom(format!("the request has no buffer {at}")))?;
                if !bytes.len().is_multiple_of(SIZE) {
                    return Err(D::Error::custom(format!("buffer {at} has {} bytes, which are no numbers of {SIZE}", bytes.len())));
                }
                Ok(Self(bytes.chunks_exact(SIZE).map(|b| <$item>::from_le_bytes(b.try_into().expect("a chunk's size"))).collect()))
            }
        }

        #[cfg(feature = "ts")]
        impl schemars::JsonSchema for $name {
            fn schema_name() -> std::borrow::Cow<'static, str> {
                stringify!($name).into()
            }
            fn json_schema(_: &mut schemars::SchemaGenerator) -> schemars::Schema {
                schemars::json_schema!({
                    "description": concat!($doc, " The text names the buffer beside it."),
                    "type": "object",
                    "properties": { "buffer": { "type": "integer", "minimum": 0 } },
                    "required": ["buffer"]
                })
            }
        }
    };
}
numbers!(Floats, f32, F32, "Float32Array", "Numbers of 32 bits, which JavaScript gets as an array it owns.");
numbers!(Doubles, f64, F64, "Float64Array", "Numbers of 64 bits, which JavaScript gets as an array it owns.");
numbers!(Indices, u32, U32, "Uint32Array", "Indices, which JavaScript gets as an array it owns.");
numbers!(Bytes, u8, U8, "Uint8Array", "A file's bytes.");
