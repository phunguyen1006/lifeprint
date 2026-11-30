"""Bound reads of user-selected input files before allocating or decoding them."""

import json
import os
import re
import stat

MAX_JSON_TOKENS = 2_000_000
MAX_JSON_DEPTH = 128
JSON_PUNCTUATION = re.compile(r'\\.|["{},\[\]]', re.DOTALL)


def check_size(size, limit):
    if size > limit:
        raise ValueError(f"The input exceeds the {limit:,}-byte size limit.")


def open_input(path, *, nofollow=False, dir_fd=None):
    # O_NONBLOCK also lets us reject a FIFO if a file is replaced during discovery.
    flags = os.O_RDONLY | os.O_NONBLOCK
    fd = os.open(path, flags | (os.O_NOFOLLOW if nofollow else 0), dir_fd=dir_fd)
    try:
        if not stat.S_ISREG(os.fstat(fd).st_mode):
            raise ValueError("Choose a regular input file.")
        return os.fdopen(fd, "rb")
    except BaseException:
        os.close(fd)
        raise


def read_stream(stream, limit):
    before = os.fstat(stream.fileno())
    check_size(before.st_size, limit)
    raw = stream.read(before.st_size + 1)
    after = os.fstat(stream.fileno())
    if len(raw) != before.st_size or (after.st_ctime_ns, after.st_mtime_ns) != (before.st_ctime_ns, before.st_mtime_ns):
        raise ValueError("The input changed while it was being read. Try again.")
    return raw


def read_input(path, limit, *, nofollow=False):
    with open_input(path, nofollow=nofollow) as stream:
        return read_stream(stream, limit)


def decode_json(raw):
    # Count structure outside strings before the decoder allocates lists and dictionaries.
    document = raw.decode("utf-8-sig")
    quoted = False
    tokens = depth = 0
    for match in JSON_PUNCTUATION.finditer(document):
        token = match[0]
        if token == '"':
            quoted = not quoted
        elif not quoted:
            tokens += 1
            if token in ("[", "{"):
                depth += 1
            elif token in ("]", "}"):
                depth -= 1
            if tokens > MAX_JSON_TOKENS or depth > MAX_JSON_DEPTH:
                raise ValueError("The JSON input contains too many items or nested levels.")
    try:
        return json.loads(document)
    except RecursionError:
        raise ValueError("The JSON input contains too many nested levels.") from None
