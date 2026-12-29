//! What JavaScript does with numbers and texts, where the names, the order or the sentences of a result hang on it.

use std::cmp::Ordering;

/// `Math.hypot` as V8 computes it (src/builtins/math.tq, MathHypot; BSD licence: kernel/NOTICE), to the last bit: scaled
/// by the largest, summed with Kahan's correction.
pub fn hypot(values: &[f64]) -> f64 {
    let most = values.iter().fold(0.0_f64, |m, v| if v.is_nan() || m.is_nan() { f64::NAN } else { m.max(v.abs()) });
    if values.iter().any(|v| v.is_infinite()) {
        return f64::INFINITY;
    }
    if most == 0.0 || most.is_nan() {
        return most;
    }
    let (mut sum, mut lost) = (0.0, 0.0);
    for v in values {
        let n = v.abs() / most;
        let summand = n * n - lost;
        let next = sum + summand;
        lost = (next - sum) - summand;
        sum = next;
    }
    sum.sqrt() * most
}

/// `Math.max` and `Math.min`, which answer NaN when either is: `f64::max` drops it, and a limit it should fail would hold.
pub trait Extreme: Copy {
    fn most(self, other: Self) -> Self;
    fn least(self, other: Self) -> Self;
}
impl Extreme for f64 {
    fn most(self, other: f64) -> f64 {
        if self.is_nan() || other.is_nan() { f64::NAN } else { self.max(other) }
    }
    fn least(self, other: f64) -> f64 {
        if self.is_nan() || other.is_nan() { f64::NAN } else { self.min(other) }
    }
}

/// `Math.sign`: 0 for 0, where Rust's `signum` says 1.
pub fn sign(x: f64) -> f64 {
    if x == 0.0 { 0.0 } else { x.signum() }
}

/// A number as `String(x)` writes it.
pub fn number(x: f64) -> String {
    if x.is_nan() {
        return "NaN".into();
    }
    if x.is_infinite() {
        return if x > 0.0 { "Infinity" } else { "-Infinity" }.into();
    }
    if x == 0.0 {
        return "0".into();
    }
    // The shortest digits that read back as `x`, as `d.ddde±x`.
    let text = format!("{:e}", x.abs());
    let (digits, exponent) = text.split_once('e').unwrap_or((&text, "0"));
    let digits: String = digits.chars().filter(|c| *c != '.').collect();
    let k = digits.len() as i32;
    let n = exponent.parse::<i32>().unwrap_or(0) + 1;
    let zeros = |count: i32| "0".repeat(count.max(0) as usize);
    let out = if k <= n && n <= 21 {
        format!("{digits}{}", zeros(n - k))
    } else if 0 < n && n <= 21 {
        format!("{}.{}", &digits[..n as usize], &digits[n as usize..])
    } else if -6 < n && n <= 0 {
        format!("0.{}{digits}", zeros(-n))
    } else {
        let e = n - 1;
        let sign = if e < 0 { '-' } else { '+' };
        if k == 1 { format!("{digits}e{sign}{}", e.abs()) } else { format!("{}.{}e{sign}{}", &digits[..1], &digits[1..], e.abs()) }
    };
    if x < 0.0 { format!("-{out}") } else { out }
}

/// `x.toFixed(places)` for numbers below 1e21: of two equally near, the larger one away from zero.
pub fn to_fixed(x: f64, places: usize) -> String {
    if !x.is_finite() || x.abs() >= 1e21 {
        return number(x);
    }
    let out = round_half_up(x.abs(), places);
    // JavaScript drops the sign of a zero it was given, not of one it rounded to.
    if x < 0.0 { format!("-{out}") } else { out }
}

/// A number's exact decimal digits cut to `places`, half rounded up. Rust's own formatting rounds half to even.
fn round_half_up(x: f64, places: usize) -> String {
    // A double has at most 1074 binary places, and as many decimal ones.
    cut_half_up(&format!("{x:.1074}"), places)
}

/// Decimal digits with more than `places` after the point, cut to those, half rounded up.
fn cut_half_up(exact: &str, places: usize) -> String {
    let point = exact.find('.').unwrap_or(exact.len());
    let mut digits: Vec<u8> = exact.bytes().filter(|b| *b != b'.').collect();
    let keep = point + places;
    let up = digits.get(keep).is_some_and(|d| *d >= b'5');
    digits.truncate(keep);
    let mut whole = point;
    if up {
        let mut at = digits.len();
        loop {
            if at == 0 {
                digits.insert(0, b'1');
                whole += 1;
                break;
            }
            at -= 1;
            if digits[at] == b'9' {
                digits[at] = b'0';
            } else {
                digits[at] += 1;
                break;
            }
        }
    }
    let text: String = digits.iter().map(|d| *d as char).collect();
    if places == 0 { text } else { format!("{}.{}", &text[..whole], &text[whole..]) }
}

/// `x.toPrecision(digits)`.
pub fn to_precision(x: f64, digits: usize) -> String {
    if !x.is_finite() {
        return number(x);
    }
    if x == 0.0 {
        return to_fixed(0.0, digits - 1);
    }
    // All the digits a double can have, so that none is rounded before the cut.
    let exact = format!("{:.1074e}", x.abs());
    let (all, exponent) = exact.split_once('e').unwrap_or((&exact, "0"));
    let mut e = exponent.parse::<i32>().unwrap_or(0);
    let mut mantissa = cut_half_up(all, digits - 1);
    if mantissa.starts_with("10") {
        mantissa = to_fixed(1.0, digits - 1);
        e += 1;
    }
    let out = if e < -6 || e >= digits as i32 {
        format!("{mantissa}e{}{}", if e < 0 { '-' } else { '+' }, e.abs())
    } else {
        round_half_up(x.abs(), (digits as i32 - 1 - e).max(0) as usize)
    };
    if x < 0.0 { format!("-{out}") } else { out }
}

/// `Number(x.toFixed(places))` as text.
pub fn rounded(x: f64, places: usize) -> String {
    number(to_fixed(x, places).parse().unwrap_or(f64::NAN))
}

/// The number nearest `x` that so many significant digits write.
pub fn significant(x: f64, digits: usize) -> f64 {
    to_precision(x, digits).parse().unwrap_or(x)
}

/// `JSON.stringify` of a list of numbers.
pub fn json_numbers(values: &[f64]) -> String {
    let one = |x: &f64| if x.is_finite() { number(*x) } else { "null".into() };
    format!("[{}]", values.iter().map(one).collect::<Vec<_>>().join(","))
}

/// `JSON.stringify` of a text.
pub fn json_text(text: &str) -> String {
    serde_json::to_string(text).expect("a text is written as JSON")
}

/// How `<` orders two strings: by their UTF-16 units.
pub fn compare(a: &str, b: &str) -> Ordering {
    if a.is_ascii() && b.is_ascii() { a.cmp(b) } else { a.encode_utf16().cmp(b.encode_utf16()) }
}

/// A stable sort that takes any comparison, also one that is no order (two places within a tolerance are "equal"), where
/// Rust's own sort may stop the program. It inserts by halving, as V8 does for lists this short.
pub fn sort_by<T>(items: &mut [T], mut order: impl FnMut(&T, &T) -> Ordering) {
    for i in 1..items.len() {
        let (mut low, mut high) = (0, i);
        while low < high {
            let middle = low + (high - low) / 2;
            if order(&items[i], &items[middle]) == Ordering::Less { high = middle } else { low = middle + 1 }
        }
        items[low..=i].rotate_right(1);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // The right sides were written by node 26.
    #[test]
    fn numbers_are_written_as_javascript_writes_them() {
        let cases = [
            (0.1, "0.1"),
            (-0.0, "0"),
            (100.0, "100"),
            (1e21, "1e+21"),
            (1e20, "100000000000000000000"),
            (1e-6, "0.000001"),
            (1e-7, "1e-7"),
            (1.5e-7, "1.5e-7"),
            (123456.789, "123456.789"),
            (-2.5, "-2.5"),
            (5e-324, "5e-324"),
            (1.7976931348623157e308, "1.7976931348623157e+308"),
            (0.30000000000000004, "0.30000000000000004"),
        ];
        for (x, text) in cases {
            assert_eq!(number(x), text);
        }
    }

    #[test]
    fn rounds_as_to_fixed_and_to_precision() {
        assert_eq!(to_fixed(0.5, 0), "1");
        assert_eq!(to_fixed(2.5, 0), "3");
        assert_eq!(to_fixed(1.005, 2), "1.00");
        assert_eq!(to_fixed(999.9996, 3), "1000.000");
        assert_eq!(to_fixed(-0.0000001, 6), "-0.000000");
        assert_eq!(rounded(-0.0000001, 6), "0");
        assert_eq!(rounded(12.3456785, 6), "12.345678");
        assert_eq!(to_precision(0.0123456, 3), "0.0123");
        assert_eq!(to_precision(1234.5, 3), "1.23e+3");
        assert_eq!(to_precision(1245.0, 3), "1.25e+3");
        assert_eq!(to_precision(9995.0, 3), "1.00e+4");
        assert_eq!(to_precision(999.5, 3), "1.00e+3");
        assert_eq!(to_precision(95.0, 1), "1e+2");
        assert_eq!(to_precision(2.5, 1), "3");
        assert_eq!(to_precision(1e-9, 3), "1.00e-9");
    }

    #[test]
    fn sorts_by_a_comparison_that_is_no_order() {
        let mut x = vec![0.3, 0.1, 0.2, 0.25, 0.05];
        sort_by(&mut x, |a: &f64, b: &f64| if (a - b).abs() < 0.1 { Ordering::Equal } else { a.total_cmp(b) });
        assert_eq!(x.len(), 5);
        assert_eq!(compare("a\u{1F600}", "a\u{FF5E}"), Ordering::Less);
    }

    #[test]
    fn hypot_is_nodes() {
        assert_eq!(hypot(&[3.0, 4.0]), 5.0);
        assert_eq!(hypot(&[3e200, 4e200]), 4.9999999999999995e200);
        assert_eq!(hypot(&[0.0728969040125876, -2.9624393097265944, 0.14249928380057922]), 2.9667602984251493);
        assert_eq!(hypot(&[-12.533562609642912, 2.4176518729213523, -0.13964715966644242]), 12.76537244257612);
        assert_eq!(hypot(&[0.04257732909619063, 0.512526929242949, -0.12506459638406123]), 0.5292804884188347);
        assert_eq!(hypot(&[]), 0.0);
        assert!(hypot(&[f64::NAN, 1.0]).is_nan());
    }
}
