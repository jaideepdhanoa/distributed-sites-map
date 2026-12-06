"""Locate repeated linework on an already attributed site plan for a human fit check.

Coordinates refer to the original page, with the origin at its top left. Only
graphic observations leave this module. Dimensions and operational capacity need
a scale, an offered footprint, aisle access and independent review.
"""
import math
import re

from PIL import Image

MIN_MARKS = 5
MAX_SEGMENTS = 900
MAX_AREAS = 4
DARK_RUN = re.compile(b"\x00{7,}")


def vector_segments(page):
    if page is None:
        return []
    segments = []
    # pdfplumber line points retain the slope direction. Bounding rectangles
    # alone cannot distinguish the two orientations of diagonal markings.
    for line in page.lines:
        points = line.get("pts") or []
        if len(points) == 2 and all(len(point) == 2 for point in points):
            segments.append(tuple(points[0]) + tuple(points[1]))
        if len(segments) > MAX_SEGMENTS:
            return []
    return segments


def raster_segments(image, angle):
    # Rotate a bounded preview to recover diagonal strokes on flattened plans.
    # These pixels are internal to analysis and need no retained page preview.
    rotated = image.rotate(angle, resample=Image.Resampling.BILINEAR, fillcolor=255)
    ink = rotated.point(lambda v: 0 if v <= 118 else 255)
    columns = ink.transpose(Image.Transpose.TRANSPOSE).tobytes()
    w, h = rotated.size
    rad = math.radians(angle)
    sine, cosine = math.sin(rad), math.cos(rad)
    def original(x, y):
        x -= w/2
        y -= h/2
        return (cosine*x-sine*y+w/2, sine*x+cosine*y+h/2)
    segments = []
    previous = set()
    for x in range(w):
        runs = set()
        for stroke in DARK_RUN.finditer(columns, x*h, (x+1)*h):
            start, end = stroke.start()-x*h, stroke.end()-x*h
            if not 0.014*min(w,h) <= end-start <= 0.19*min(w,h):
                continue
            runs.add((start,end))
            if any(abs(start-a)<=2 and abs(end-b)<=2 for a,b in previous):
                continue
            segments.append(original(x,start) + original(x,end))
            if len(segments)>MAX_SEGMENTS:
                return []
        previous = runs
    return segments


def regular_rows(segments, width, height):
    """Group similarly oriented marks by projected depth and regular spacing."""
    short_side = min(width,height)
    marks = []
    for x1,y1,x2,y2 in segments:
        if not all(math.isfinite(v) for v in (x1,y1,x2,y2)):
            continue
        dx,dy = x2-x1,y2-y1
        length = math.hypot(dx,dy)
        if not 0.012*short_side <= length <= 0.20*short_side:
            continue
        theta = math.atan2(dy,dx) % math.pi
        marks.append((theta,length,(x1+x2)/2,(y1+y2)/2,(x1,y1,x2,y2)))
    boxes = []
    consumed = set()
    for index,(theta,length,cx,cy,_) in enumerate(marks):
        if index in consumed:
            continue
        dx,dy = math.cos(theta), math.sin(theta)
        peers = []
        for j,(angle,size,x,y,points) in enumerate(marks):
            if j in consumed or abs(math.sin(theta-angle))>0.09 or abs(size-length)>0.18*length:
                continue
            if abs((x-cx)*dx+(y-cy)*dy)>0.15*length:
                continue
            peers.append((-(x-cx)*dy+(y-cy)*dx,j,points))
        peers.sort()
        distinct = []
        for peer in peers:
            if not distinct or peer[0]-distinct[-1][0] > 0.09*length:
                distinct.append(peer)
        for start in range(len(distinct)-MIN_MARKS+1):
            if distinct[start][1] in consumed:
                continue
            pitch = distinct[start+1][0]-distinct[start][0]
            if not 0.23*length <= pitch <= 0.82*length:
                continue
            end = start+2
            while end<len(distinct) and abs(distinct[end][0]-distinct[end-1][0]-pitch)<=0.19*pitch:
                end += 1
            if end-start < MIN_MARKS:
                continue
            row = distinct[start:end]
            consumed.update(mark[1] for mark in row)
            points = [mark[2] for mark in row]
            bounds = (min(min(p[0],p[2]) for p in points)/width, min(min(p[1],p[3]) for p in points)/height,
                      max(max(p[0],p[2]) for p in points)/width, max(max(p[1],p[3]) for p in points)/height)
            if all(0 <= n <= 1 for n in bounds):
                boxes.append(bounds)
            if len(boxes) >= MAX_AREAS:
                return boxes
    return boxes


def overlaps(a,b):
    intersection = max(0,min(a[2],b[2])-max(a[0],b[0])) * max(0,min(a[3],b[3])-max(a[1],b[1]))
    smaller = min((a[2]-a[0])*(a[3]-a[1]), (b[2]-b[0])*(b[3]-b[1]))
    return intersection > smaller*0.55


def find_plan_regions(page, image):
    """Call only for premises-matched site plans, excluding tables and locator maps."""
    areas = []
    if page is not None:
        areas = regular_rows(vector_segments(page), page.width, page.height)
    if image is not None and len(areas) < MAX_AREAS:
        preview = image.convert("L")
        preview.thumbnail((640,640))
        for angle in (0,90,30,60,120,150,45,135):
            candidates = regular_rows(raster_segments(preview,angle), *preview.size)
            for candidate in candidates:
                if not any(overlaps(candidate,a) for a in areas):
                    areas.append(candidate)
                if len(areas) >= MAX_AREAS:
                    break
            if len(areas) >= MAX_AREAS:
                break
    return [{"kind":"parking","box":[round(n,5) for n in area],
             "text":"Repeated parallel marks on the plan. Check whether this is a parking row, then verify scale, aisle clearance and control of the marked area."}
            for area in areas]
