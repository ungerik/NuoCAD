//! Answers as JSON. JSON has no number for infinity or "not a number", and serde_json writes `null` for one, which is also
//! what an answer that is left open looks like. This writer says where it met one instead, so that the answer becomes a
//! failure.

use crate::buffer::broken_buffer;
use serde::ser::{self, Serialize, Serializer};
use std::fmt::Display;

/// `value` as JSON, or the place of the first number in it that is not finite, as `value.center.2`.
pub fn text(value: &impl Serialize) -> Result<String, String> {
    let mut to = Writer::default();
    value.serialize(&mut to).expect("an answer is written as JSON");
    let broken = to.broken.or_else(|| broken_buffer().map(|at| format!("buffer {at}")));
    match broken {
        None => Ok(String::from_utf8(to.out).expect("JSON is UTF-8")),
        Some(place) => Err(place),
    }
}

#[derive(Default)]
struct Writer {
    out: Vec<u8>,
    /// The fields and items that lead to what is written now.
    path: Vec<Step>,
    broken: Option<String>,
}

#[derive(Clone, Copy)]
enum Step {
    Field(&'static str),
    Item(usize),
}

impl Writer {
    fn not_finite(&mut self) {
        let step = |s: &Step| match s {
            Step::Field(name) => (*name).to_owned(),
            Step::Item(at) => at.to_string(),
        };
        self.broken.get_or_insert_with(|| self.path.iter().map(step).collect::<Vec<_>>().join("."));
    }
    fn plain(&mut self, value: &impl Serialize) -> Result<(), Error> {
        serde_json::to_writer(&mut self.out, value).map_err(|e| Error(e.to_string()))
    }
    fn open(&mut self, with: u8) -> List<'_> {
        self.out.push(with);
        List { to: self, count: 0, end: if with == b'{' { b"}" } else { b"]" } }
    }
}

/// An array or an object that is being written.
struct List<'a> {
    to: &'a mut Writer,
    count: usize,
    end: &'static [u8],
}

impl List<'_> {
    fn next(&mut self) {
        if self.count > 0 {
            self.to.out.push(b',');
        }
        self.count += 1;
    }
    fn item(&mut self, value: &(impl Serialize + ?Sized)) -> Result<(), Error> {
        self.next();
        self.to.path.push(Step::Item(self.count - 1));
        value.serialize(&mut *self.to)?;
        self.to.path.pop();
        Ok(())
    }
    fn field(&mut self, name: &'static str, value: &(impl Serialize + ?Sized)) -> Result<(), Error> {
        self.next();
        self.to.plain(&name)?;
        self.to.out.push(b':');
        self.to.path.push(Step::Field(name));
        value.serialize(&mut *self.to)?;
        self.to.path.pop();
        Ok(())
    }
    fn close(self) {
        self.to.out.extend_from_slice(self.end);
    }
}

#[derive(Debug)]
struct Error(String);
impl Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}
impl std::error::Error for Error {}
impl ser::Error for Error {
    fn custom<T: Display>(message: T) -> Self {
        Self(message.to_string())
    }
}

fn none_such(what: &str) -> Error {
    Error(format!("an answer with {what}"))
}

macro_rules! as_serde_json_does {
    ($($name:ident: $type:ty),*) => { $(fn $name(self, x: $type) -> Result<(), Error> { self.plain(&x) })* };
}

impl<'a> Serializer for &'a mut Writer {
    type Ok = ();
    type Error = Error;
    type SerializeSeq = List<'a>;
    type SerializeTuple = List<'a>;
    type SerializeTupleStruct = List<'a>;
    type SerializeTupleVariant = ser::Impossible<(), Error>;
    type SerializeMap = ser::Impossible<(), Error>;
    type SerializeStruct = List<'a>;
    type SerializeStructVariant = ser::Impossible<(), Error>;

    as_serde_json_does!(serialize_bool: bool, serialize_i8: i8, serialize_i16: i16, serialize_i32: i32, serialize_i64: i64,
        serialize_u8: u8, serialize_u16: u16, serialize_u32: u32, serialize_u64: u64, serialize_char: char, serialize_str: &str);

    fn serialize_f32(self, x: f32) -> Result<(), Error> {
        self.serialize_f64(f64::from(x))
    }
    fn serialize_f64(self, x: f64) -> Result<(), Error> {
        if !x.is_finite() {
            self.not_finite();
        }
        self.plain(&x)
    }
    fn serialize_none(self) -> Result<(), Error> {
        self.serialize_unit()
    }
    fn serialize_some<T: Serialize + ?Sized>(self, value: &T) -> Result<(), Error> {
        value.serialize(self)
    }
    fn serialize_unit(self) -> Result<(), Error> {
        self.out.extend_from_slice(b"null");
        Ok(())
    }
    fn serialize_unit_struct(self, _: &'static str) -> Result<(), Error> {
        self.serialize_unit()
    }
    fn serialize_unit_variant(self, _: &'static str, _: u32, variant: &'static str) -> Result<(), Error> {
        self.plain(&variant)
    }
    fn serialize_newtype_struct<T: Serialize + ?Sized>(self, _: &'static str, value: &T) -> Result<(), Error> {
        value.serialize(self)
    }
    fn serialize_seq(self, _: Option<usize>) -> Result<List<'a>, Error> {
        Ok(self.open(b'['))
    }
    fn serialize_tuple(self, _: usize) -> Result<List<'a>, Error> {
        Ok(self.open(b'['))
    }
    fn serialize_tuple_struct(self, _: &'static str, _: usize) -> Result<List<'a>, Error> {
        Ok(self.open(b'['))
    }
    fn serialize_struct(self, _: &'static str, _: usize) -> Result<List<'a>, Error> {
        Ok(self.open(b'{'))
    }
    // No answer has one of these: an enum with fields says its kind in one of them, or is told by what it has.
    fn serialize_map(self, _: Option<usize>) -> Result<Self::SerializeMap, Error> {
        Err(none_such("a map"))
    }
    fn serialize_bytes(self, _: &[u8]) -> Result<(), Error> {
        Err(none_such("bytes, which go into a buffer"))
    }
    fn serialize_newtype_variant<T: Serialize + ?Sized>(self, _: &'static str, _: u32, variant: &'static str, _: &T) -> Result<(), Error> {
        Err(none_such(variant))
    }
    fn serialize_tuple_variant(self, _: &'static str, _: u32, variant: &'static str, _: usize) -> Result<Self::SerializeTupleVariant, Error> {
        Err(none_such(variant))
    }
    fn serialize_struct_variant(self, _: &'static str, _: u32, variant: &'static str, _: usize) -> Result<Self::SerializeStructVariant, Error> {
        Err(none_such(variant))
    }
}

macro_rules! items {
    ($($trait:ident $method:ident),*) => { $(impl ser::$trait for List<'_> {
        type Ok = ();
        type Error = Error;
        fn $method<T: Serialize + ?Sized>(&mut self, value: &T) -> Result<(), Error> { self.item(value) }
        fn end(self) -> Result<(), Error> { self.close(); Ok(()) }
    })* };
}
items!(SerializeSeq serialize_element, SerializeTuple serialize_element, SerializeTupleStruct serialize_field);

impl ser::SerializeStruct for List<'_> {
    type Ok = ();
    type Error = Error;
    fn serialize_field<T: Serialize + ?Sized>(&mut self, name: &'static str, value: &T) -> Result<(), Error> {
        self.field(name, value)
    }
    fn end(self) -> Result<(), Error> {
        self.close();
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::*;

    fn built() -> BodyDistance {
        BodyDistance { distance: 0.1, from: [-0.0, 1e-7, 1e21], to: [1.0, 2.5, 5e-324], inner: false }
    }

    #[test]
    fn writes_what_serde_json_writes() {
        let kinds = [
            Tessellation::Print {
                positions: Floats(vec![1.0]),
                indices: Indices(vec![0]),
                faces: vec![FaceRange { start: 0, count: 3, center: [1.0, 2.0, 3.0] }],
            },
            Tessellation::Print { positions: Floats::default(), indices: Indices::default(), faces: Vec::new() },
        ];
        let notice = Notice { code: NoticeCode::CornerFlat, detail: "a \"quoted\" word,\n a line and \u{1F600}".into() };
        let failure = FailureKind::Stopped { stage: "check".into(), after_ms: 1.5 };
        let done = Done { value: Response::Share(None), history: History::default(), notices: vec![notice], spent: Spent::default() };
        assert_eq!(text(&built()).unwrap(), serde_json::to_string(&built()).unwrap());
        assert_eq!(text(&failure).unwrap(), serde_json::to_string(&failure).unwrap());
        assert_eq!(text(&done).unwrap(), serde_json::to_string(&done).unwrap());
        let own = text(&kinds).unwrap();
        take_out();
        assert_eq!(own, serde_json::to_string(&kinds).unwrap());
        take_out();
    }

    #[test]
    fn names_the_first_number_that_is_not_finite() {
        let mut two = [built(), built()];
        two[1].to[2] = f64::NAN;
        two[1].inner = true;
        assert_eq!(text(&two), Err("1.to.2".into()));
        assert_eq!(text(&Doubles(vec![0.0, f64::INFINITY])), Err("buffer 0".into()));
        take_out();
    }
}
