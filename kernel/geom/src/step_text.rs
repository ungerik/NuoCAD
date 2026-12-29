//! The text of a STEP file. Translated from `joinWrappedStrings` of src/kernel/replicad.ts.

/// The text with every line break inside a string taken out. OCCT's writer breaks long lines wherever they reach its width,
/// inside a string too and even inside one UTF-8 character, which nobody could read then; ISO 10303-21 reads a string's line
/// breaks as nothing.
pub fn joined_strings(mut text: Vec<u8>) -> Vec<u8> {
    let (mut kept, mut quoted, mut at) = (0, false, 0);
    while at < text.len() {
        let c = text[at];
        // A comment outside a string stays as it is: a quote in it starts none.
        let comment = !quoted && c == b'/' && text.get(at + 1) == Some(&b'*');
        let end = if comment { text[at + 2..].windows(2).position(|w| w == b"*/").map_or(text.len(), |k| at + k + 4) } else { at + 1 };
        if c == b'\'' {
            quoted = !quoted;
        }
        if !(quoted && matches!(c, b'\n' | b'\r')) {
            text.copy_within(at..end, kept);
            kept += end - at;
        }
        at = end;
    }
    text.truncate(kept);
    text
}

#[cfg(test)]
mod tests {
    use super::joined_strings;

    fn joined(text: &str) -> String {
        String::from_utf8(joined_strings(text.into())).unwrap()
    }

    #[test]
    fn breaks_go_inside_strings_alone() {
        assert_eq!(joined("#1=A('a\nb\r\nc','it''s\n');\n#2=B(\n1.);\n"), "#1=A('abc','it''s');\n#2=B(\n1.);\n");
        assert_eq!(joined(""), "");
    }

    #[test]
    fn a_comment_stays_whole() {
        assert_eq!(joined("/* it's\n*/#1=A('x\ny');"), "/* it's\n*/#1=A('xy');");
        assert_eq!(joined("'/*\n'/*'\n"), "'/*'/*'\n", "in a string it is no comment, and one without an end runs to the last byte");
        assert_eq!(joined("/"), "/");
    }

    /// The input of the joiner's test in tests/step-export.test.ts.
    #[test]
    fn a_character_broken_in_two_is_one_again() {
        let broken = [b"#1=X('ab\n\r\ncd');\n/* it's */\n#2=Y('".as_slice(), &[0xe9, 0x83, 0x0a, 0xa8], b"');"].concat();
        assert_eq!(joined_strings(broken), "#1=X('abcd');\n/* it's */\n#2=Y('部');".as_bytes());
    }
}
