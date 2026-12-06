"""Feature tests for humanize.parse_size."""

from __future__ import annotations

import pytest

import humanize
from humanize import filesize

P = "KMGTPEZYRQ"


def test_ac1_grammar_whitespace():
    for s in ["1.5MB", "1.5 MB", "1.5   MB", "1.5\t \tMB", "  1.5 MB  "]:
        assert humanize.parse_size(s) == 1500000


def test_ac2_number_forms():
    assert humanize.parse_size("1") == 1
    assert humanize.parse_size("1.5") == 2
    assert humanize.parse_size(".5 KB") == 500
    assert humanize.parse_size("1.") == 1
    assert humanize.parse_size("0.5 B") == 1


@pytest.mark.parametrize(
    "s",
    ["1,000 B", "1_000", "1e3", "1E3 B", "nan", "inf", "infinity", ".",
     "1..5 MB", "1.2.3", "-", "+ MB", "+", "- 5", "٣ B", "１ MB", "1.５ MB",
     "1 MB", " 1 MB", "1 MB "],
)
def test_ac3_invalid_numbers(s):
    with pytest.raises(ValueError):
        humanize.parse_size(s)


@pytest.mark.parametrize("s", ["--5", "+-5", "-+5", "- -5"])
def test_ac4_double_sign(s):
    with pytest.raises(ValueError):
        humanize.parse_size(s)


def test_ac4_sign_with_surrounding_space():
    assert humanize.parse_size("  -5 B ") == -5
    assert humanize.parse_size("\t+5") == 5


def test_ac5_case_insensitive():
    for s in ["1 mb", "1 Mb", "1 MB", "1 mB", "1 Mb  "]:
        assert humanize.parse_size(s) == 1000000


def test_ac6_byte_units():
    assert humanize.parse_size("512") == 512
    assert humanize.parse_size("512 bytes") == 512
    assert humanize.parse_size("1 Byte") == 1
    assert humanize.parse_size("300B") == 300
    assert humanize.parse_size("300b") == 300
    assert humanize.parse_size("3 BYTE") == 3


def test_ac7_decimal_units():
    for s in ["kB", "KB", "kb"]:
        assert humanize.parse_size("1 " + s) == 10**3
    for i, p in enumerate(P, start=1):
        assert humanize.parse_size(f"1 {p}B") == 1000**i
        assert humanize.parse_size(f"1 {p.lower()}b") == 1000**i
    assert humanize.parse_size("3.0 MB") == 3000000


def test_ac8_binary_units():
    for i, p in enumerate(P, start=1):
        assert humanize.parse_size(f"1 {p}iB") == 1024**i
        assert humanize.parse_size(f"1 {p.lower()}ib") == 1024**i
    assert humanize.parse_size("1 kib") == 1024
    assert humanize.parse_size("2 GiB") == 2147483648


def test_ac9_gnu_units():
    for i, p in enumerate(P, start=1):
        assert humanize.parse_size(f"1{p}") == 1024**i
        assert humanize.parse_size(f"1{p.lower()}") == 1024**i
    assert humanize.parse_size("2K") == 2048
    assert humanize.parse_size("2 k") == 2048
    assert humanize.parse_size("1M") == 1048576
    assert humanize.parse_size("2.9K") == 2970


def test_ac10_spelling_split():
    assert humanize.parse_size("1 K") == 1024
    assert humanize.parse_size("1 KB") == 1000
    assert humanize.parse_size("300B") == 300


def test_ac11_exact_rounding():
    cases = {
        "1.5 MB": 1500000, "1.5 KiB": 1536, "0.5 B": 1, "0.4 B": 0,
        "1.0 QB": 10**30, "0.1 KB": 100, "2.5 B": 3, "0.0005 KB": 1,
        "0.0004 KB": 0,
    }
    for s, expected in cases.items():
        assert humanize.parse_size(s) == expected, s
    assert humanize.parse_size("0.1234567890123456789012345 QB") == (
        123456789012345678901234500000
    )
    assert humanize.parse_size("12345678901234567890.5 B") == 12345678901234567891


def test_ac12_return_type_int():
    for s in ["0", "0 MB", "0.0 GiB", "1 QiB", "1.5 MB"]:
        r = humanize.parse_size(s)
        assert type(r) is int
    assert humanize.parse_size("0") == 0
    assert humanize.parse_size("0 MB") == 0
    assert humanize.parse_size("1 QiB") > 2**63


def test_ac13_signs():
    assert humanize.parse_size("-4.0 KiB") == -4096
    assert humanize.parse_size("-1.5 MB") == -1500000
    assert humanize.parse_size("-0.5 B") == -1
    assert humanize.parse_size("-0.4 B") == 0
    assert humanize.parse_size("-0") == 0
    assert humanize.parse_size("+2 MB") == 2000000


def test_ac14_round_trip():
    ns = humanize.naturalsize
    for n in [1, 300, 3000000, 10**28, 0, 5]:
        assert humanize.parse_size(ns(n)) == n
    for n in [4096, -4096, 0]:
        assert humanize.parse_size(ns(n, binary=True)) == n
    for n in [300, 2048, 0]:
        assert humanize.parse_size(ns(n, gnu=True)) == n
    assert humanize.parse_size("1 Byte") == 1
    assert humanize.parse_size("5 Bytes") == 5
    assert humanize.parse_size("0 Bytes") == 0


@pytest.mark.parametrize("v", [None, 1024, 1.5, b"1 MB", ["1 MB"]])
def test_ac15_type_error(v):
    with pytest.raises(TypeError) as exc:
        humanize.parse_size(v)
    assert type(v).__name__ in str(exc.value)


def test_ac15_str_subclass():
    class S(str):
        pass

    assert humanize.parse_size(S("2 KiB")) == 2048


@pytest.mark.parametrize("s", ["", "   ", "\t\n"])
def test_ac16_empty(s):
    with pytest.raises(ValueError) as exc:
        humanize.parse_size(s)
    assert str(exc.value) == f"Could not parse file size: {s!r}"


@pytest.mark.parametrize(
    "s",
    ["MB", "KiB", "5 parsecs", "5 KIBB", "5 MiBB", "5 iB", "5 Bits", "5 kbit",
     "5 KiK", "5 Ki", "1 2 MB", "5 MB extra", "5 M B", "5 BB", "5 Mi"],
)
def test_ac17_invalid_inputs(s):
    with pytest.raises(ValueError):
        humanize.parse_size(s)


def test_ac18_message():
    with pytest.raises(ValueError) as exc:
        humanize.parse_size("5 parsecs")
    assert str(exc.value) == "Could not parse file size: '5 parsecs'"
    with pytest.raises(ValueError) as exc:
        humanize.parse_size("1,000 B")
    assert str(exc.value) == "Could not parse file size: '1,000 B'"


def test_ac19_no_side_effects():
    before = dict(filesize.suffixes)
    with pytest.raises(ValueError):
        humanize.parse_size("bad")
    assert humanize.parse_size("1 KB") == 1000
    assert filesize.suffixes == before


def test_ac20_locale_independent():
    try:
        try:
            humanize.activate("fr_FR")
        except FileNotFoundError:
            pytest.skip("fr_FR locale not available")
        assert humanize.parse_size("1.5 MB") == 1500000
        assert humanize.parse_size("2 GiB") == 2147483648
        with pytest.raises(ValueError):
            humanize.parse_size("1,5 MB")
    finally:
        humanize.deactivate()
    assert humanize.parse_size("1.5 MB") == 1500000


def test_ac20_no_translation_calls(monkeypatch):
    def boom(*a, **k):
        raise AssertionError("translation machinery used")

    monkeypatch.setattr(filesize, "_", boom)
    assert humanize.parse_size("1.5 MB") == 1500000


def test_ac21_public_interface_and_existing():
    assert humanize.parse_size is filesize.parse_size
    assert "parse_size" in humanize.__all__
    assert humanize.naturalsize(3000000) == "3.0 MB"
    assert humanize.naturalsize(3000, gnu=True) == "2.9K"
    assert filesize.suffixes["gnu"] == "KMGTPEZYRQ"
    assert len(filesize.suffixes["decimal"]) == 10


def test_ac1_ascii_whitespace_only():
    assert humanize.parse_size("\t\n\r\f\v1\f\vMB \n") == 1000000


def test_ac21_no_leftover_module_names():
    assert not hasattr(filesize, "_i")
    assert not hasattr(filesize, "_p")
