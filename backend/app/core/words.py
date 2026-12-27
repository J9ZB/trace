"""Small helpers for the sentences Trace shows."""


def count(n: int, one: str, many: str | None = None) -> str:
    """count(1, "file") is "1 file", count(3, "file") is "3 files"."""
    return f"{n:,} {one if n == 1 else many or one + 's'}"
