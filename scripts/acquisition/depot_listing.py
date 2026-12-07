"""Read explicit document links from one publisher page. Never load page assets."""
from html.parser import HTMLParser
import re
from urllib.parse import urldefrag, urljoin, urlsplit


class ListingReview(ValueError):
    pass


DOCUMENT = re.compile(r"\b(?:brochure|flyer|offering memorandum|property particulars|site plan|floor plan|marketing (?:materials|package))s?\b", re.I)
POLICY = re.compile(r"\b(?:privacy|cookie|terms|disclaimer|accessibility)\b", re.I)


class ListingLinks(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.anchors = []
        self.text = []
        self.anchor = None
        self.base = None
        self.ignored = None
        self.password = False

    def handle_starttag(self, tag, attrs):
        if self.ignored:
            return
        attr = dict(attrs)
        if tag in ("script", "style", "template", "noscript"):
            self.ignored = tag
        elif tag == "input" and (attr.get("type") or "").lower() == "password":
            self.password = True
        elif tag == "base" and self.base is None:
            self.base = attr.get("href") or ""
        elif tag in ("iframe", "embed", "object"):
            href = attr.get("data" if tag == "object" else "src") or ""
            if href and (attr.get("type") == "application/pdf" or urlsplit(href).path.lower().endswith(".pdf")):
                self.anchors.append([href, [], "application/pdf"])
        elif tag in ("a", "link"):
            href = (attr.get("href") or "").strip()
            label = " ".join(attr.get(key) or "" for key in ("title", "aria-label", "download"))
            if tag == "a":
                self.anchor = [href, [label], attr.get("type") or ""]
                self.anchors.append(self.anchor)
            elif "alternate" in (attr.get("rel") or "").lower().split() and attr.get("type") == "application/pdf":
                self.anchors.append([href, [label], "application/pdf"])

    def handle_endtag(self, tag):
        if tag == self.ignored:
            self.ignored = None
        if tag == "a":
            self.anchor = None

    def handle_data(self, data):
        if not self.ignored:
            self.text.append(data)
            if self.anchor is not None:
                self.anchor[1].append(data)


def candidate_url(body, page_url):
    from depot_document_extract import rights_restricted

    parser = ListingLinks()
    parser.feed(body.decode("utf-8", errors="replace"))
    parser.close()
    if parser.password:
        raise ListingReview("Listing requires sign-in. Request a shareable property-specific original.")
    if rights_restricted(" ".join(parser.text)):
        raise ListingReview("Publisher page restricts use. Confirm permission for the original with its owner.")
    base = urljoin(page_url, parser.base or "")
    candidates = set()
    for href, label, kind in parser.anchors:
        if not href or href.startswith("#"):
            continue
        target = urldefrag(urljoin(base, href)).url
        path = urlsplit(target).path
        filename = path.rsplit("/", 1)[-1]
        description = re.sub(r"[_-]+", " ", filename + " " + " ".join(label))
        if POLICY.search(description):
            continue
        if kind.lower() == "application/pdf" or path.lower().endswith(".pdf") or DOCUMENT.search(description):
            candidates.add(target)
    if not candidates:
        raise ListingReview("Listing has no explicit flyer or plan link. Locate the publisher's property-specific original.")
    if len(candidates) != 1:
        raise ListingReview("Listing links to multiple documents. Select and register each original for the offered premises.")
    return candidates.pop()
