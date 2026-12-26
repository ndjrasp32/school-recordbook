"""Extract only the report body. Read stdin and write JSON, without working files."""
import io
import json
import re
import resource
import subprocess
import sys
import zipfile
from pathlib import Path
from xml.etree import ElementTree

MB = 1024 ** 2
for kind, limit in ((resource.RLIMIT_AS, 512 * MB), (resource.RLIMIT_CPU, 22),
                    (resource.RLIMIT_CORE, 0), (resource.RLIMIT_FSIZE, 0)):
    resource.setrlimit(kind, (limit, limit))


class Rejected(Exception):
    pass


def hwpx(data):
    # Do not unpack paths, follow manifest links, or process scripts/embedded objects.
    with zipfile.ZipFile(io.BytesIO(data)) as doc:
        if len(doc.infolist()) > 2000:
            raise Rejected('size')
        parts = {}
        total = 0
        for item in doc.infolist():
            match = re.fullmatch(r'Contents/section([0-9]{1,4})\.xml', item.filename)
            if not match:
                continue
            index = int(match[1])
            if index in parts or item.flag_bits & 1 or item.compress_type not in (0, 8):
                raise Rejected('format')
            total += item.file_size
            if total > 16 * MB or len(parts) >= 100:
                raise Rejected('size')
            parts[index] = item
        if 0 not in parts:
            raise Rejected('format')
        for n, item in sorted(parts.items()):
            raw = doc.read(item).decode('utf-8-sig')
            if '\x00' in raw or re.search(r'<!\s*(DOCTYPE|ENTITY)', raw, re.I):
                raise Rejected('format')
            root = ElementTree.fromstring(raw)
            if root.tag.split('}')[-1] != 'sec':
                raise Rejected('format')
            output = []

            def read(node, depth):
                tag = node.tag.split('}')[-1]
                if depth > 96:
                    raise Rejected('size')
                if tag in ('header', 'footer', 'memo', 'comment', 'script', 'delete', 'hiddenComment'):
                    return
                if tag == 't' and node.text:
                    output.append(node.text)
                if tag in ('lineBreak', 'tab'):
                    output.append('\n' if tag == 'lineBreak' else ' ')
                for child in node:
                    read(child, depth+1)
                    if tag == 't' and child.tail:
                        output.append(child.tail)
                if tag == 'p':
                    output.append('\n')

            read(root, 0)
            yield '구역 '+str(n+1), ''.join(output)


def run(args, data, timeout=6):
    return subprocess.run(args, input=data, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                          check=True, timeout=timeout).stdout


def pdf(data, warnings):
    if b'%PDF-' not in data[:1024]:
        raise Rejected('format')
    pages = run(['/usr/bin/pdftotext', '-enc', 'UTF-8', '-f', '1', '-l', '81', '-', '-'], data)
    pages = pages.decode('utf-8').split('\f')
    if pages and not pages[-1].strip():
        pages.pop()
    if len(pages) > 80:
        raise Rejected('size')
    scans = 0
    for i, text in enumerate(pages, 1):
        label = str(i)+'쪽'
        if not text.strip():
            scans += 1
            if scans <= 5 and Path('/usr/bin/tesseract').is_file():
                try:
                    image = run(['/usr/bin/pdftoppm', '-f', str(i), '-l', str(i), '-singlefile',
                                 '-gray', '-scale-to', '1800', '-'], data)
                    text = run(['/usr/bin/tesseract', 'stdin', 'stdout', '-l', 'kor+eng', '--psm', '6'], image).decode('utf-8')
                    label += ' · 문자 인식'
                except (OSError, subprocess.SubprocessError):
                    text = ''
            if not text.strip():
                warnings.append(str(i)+'쪽')
        yield label, text


def plain_text(data):
    # Treat submissions as untrusted plain text. No HTML, path, or command interpretation.
    if len(data) > 4 * 120000 + 3:
        raise Rejected('size')
    try:
        text = data.decode('utf-8-sig').replace('\r\n', '\n').replace('\r', '\n')
    except UnicodeDecodeError:
        raise Rejected('encoding')
    if re.search(r'[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]', text):
        raise Rejected('encoding')
    if len(text) > 120000:
        raise Rejected('size')
    # Keep a short report and each labelled activity individually selectable.
    sections = re.split(r'(?m)(?=^\[(?:활동|학급 질의응답) [0-9]{1,4}\])', text)
    if len(sections) > 600:
        raise Rejected('size')
    for i, part in enumerate(sections, 1):
        yield '본문 '+str(i), part


def extract(kind, data):
    warnings, chunks = [], []
    if kind not in ('hwpx', 'pdf', 'txt') or len(data) > 25 * MB:
        raise Rejected('format')
    pages = plain_text(data) if kind == 'txt' else hwpx(data) if kind == 'hwpx' else pdf(data, warnings)
    length = 0
    for label, text in pages:
        text = re.sub(r'[\x00-\x08\x0b-\x1f\x7f]', ' ', text).strip()
        length += len(text)
        if length > 120000:
            raise Rejected('size')
        while text:
            end = len(text)
            if end > 2000:
                end = max(text.rfind('\n', 900, 2000), text.rfind(' ', 900, 2000))
                if end == -1:
                    end = 2000
            title = '텍스트 '+str(len(chunks)+1) if kind == 'txt' else label
            chunks.append({'label': title, 'text': text[:end]})
            text = text[end:].strip()
    if not chunks:
        raise Rejected('empty')
    return {'chunks': chunks, 'skipped': warnings}


if __name__ == '__main__':
    try:
        result = extract(sys.argv[1], sys.stdin.buffer.read(25 * MB + 1))
    except Rejected as exc:
        result = {'error': str(exc)}
    except (subprocess.TimeoutExpired, MemoryError):
        result = {'error': 'size'}
    except Exception:
        result = {'error': 'format'}
    print(json.dumps(result, ensure_ascii=False))
