import math
from types import SimpleNamespace
import unittest
from PIL import Image, ImageDraw

from depot_plan_geometry import find_plan_regions


def vector_page(marks):
    return SimpleNamespace(width=500, height=400,
        lines=[{"pts":[(x,y),(x+dx,y+dy)]} for x,y,dx,dy in marks])


class PlanGeometryTests(unittest.TestCase):
    def test_vector_row_returns_normalized_evidence_without_measured_capacity(self):
        result = find_plan_regions(vector_page([(80+x*12, 90, 0, 30) for x in range(7)]), None)
        self.assertEqual(len(result), 1)
        self.assertEqual(result[0]["box"], [0.16, 0.225, 0.304, 0.3])
        self.assertEqual(set(result[0]), {"text","kind","box"})

    def test_diagonally_arranged_vector_row(self):
        a = math.pi/4
        marks = [(150+i*12*math.cos(a), 180+i*12*math.sin(a),
                  -30*math.sin(a), 30*math.cos(a)) for i in range(8)]
        self.assertEqual(len(find_plan_regions(vector_page(marks),None)), 1)

    def test_flattened_plan_and_vector_regions_are_deduplicated(self):
        drawing = Image.new("L",(500,400),color=255)
        pen = ImageDraw.Draw(drawing)
        for x in range(80,155,12):
            pen.line((x,90,x,120),fill=0,width=2)
        vector = vector_page([(x,90,0,30) for x in range(80,155,12)])
        self.assertEqual(len(find_plan_regions(None,drawing)),1)
        self.assertEqual(len(find_plan_regions(vector,drawing)),1)

    def test_blank_page_or_few_markings_supply_no_positive_evidence(self):
        self.assertEqual(find_plan_regions(None,Image.new("L",(200,300),255)),[])
        self.assertEqual(find_plan_regions(vector_page([(80+x*12,90,0,30) for x in range(4)]),None),[])
        self.assertEqual(find_plan_regions(vector_page([(x,90,0,30) for x in (20,34,83,120,210)]),None),[])


if __name__ == "__main__":
    unittest.main()
