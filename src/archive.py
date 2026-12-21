"""Read conversation data in memory. No extraction to paths or active web content."""
from html.parser import HTMLParser
import json
import re
import sys
import zipfile


class Activity(HTMLParser):
    """Visible text of Takeout activity cards. Only used for a Gemini-specific folder."""
    def __init__(self):
        super().__init__()
        self.depth = self.skip = 0
        self.parts = []
        self.messages = []

    def handle_starttag(self, tag, attrs):
        if tag in ("script", "style"):
            self.skip += 1
        if tag == "div":
            classes = (dict(attrs).get("class") or "").split()
            if self.depth:
                self.depth += 1
            elif "content-cell" in classes and "mdl-typography--text-right" not in classes:
                self.depth = 1
                self.parts = []
        if tag in ("br", "p", "li") and self.depth:
            self.parts.append("\n")

    def handle_data(self, data):
        if self.depth and not self.skip:
            self.parts.append(data)

    def handle_endtag(self, tag):
        if tag in ("script", "style"):
            self.skip = max(0, self.skip - 1)
        if tag == "div" and self.depth:
            self.depth -= 1
            if self.depth == 0:
                text = "".join(self.parts).strip()
                if text:
                    self.messages.append({"role": "unknown", "text": text})


def relevant(name):
    if re.search(r'(^|/)conversations(?:-\d+)?\.json$', name, re.I):
        return True
    if re.search(r'(^|/)(MyActivity|マイ アクティビティ|マイアクティビティ|Gemini Apps)\.(json|html)$', name, re.I):
        return "/" not in name and name.lower().endswith(".json") or re.search(r'(gemini|bard)', name, re.I)
    return False


with zipfile.ZipFile(sys.argv[1]) as archive:
    members = [x for x in archive.infolist() if relevant(x.filename)]
    if not members or len(members) > 128 or sum(x.file_size for x in members) > 64 * 1024 * 1024:
        sys.exit(2)
    data = []
    for member in members:
        raw = archive.read(member)
        if member.filename.lower().endswith(".html"):
            parser = Activity()
            parser.feed(raw.decode("utf-8-sig"))
            parser.close()
            data.append({"source": "Gemini", "messages": parser.messages})
        else:
            data.append(json.loads(raw))
    sys.stdout.buffer.write(json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode())
