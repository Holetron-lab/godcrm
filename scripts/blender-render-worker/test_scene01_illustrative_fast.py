import ast
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import Mock

import worker

ROOT = Path(__file__).parent
TEMPLATE_ID = 'martin-eden-scene01-illustrative-fast-v6'
TEMPLATE_PATH = ROOT / 'templates' / 'martin_eden_scene01_illustrative_fast_v6.py'


class FastIllustrativeProfileTests(unittest.TestCase):
    def setUp(self):
        self.source = TEMPLATE_PATH.read_text()
        self.tree = ast.parse(self.source)

    def test_template_is_registered_and_hash_verified(self):
        templates = worker.load_templates(ROOT)
        self.assertIn(TEMPLATE_ID, templates)
        self.assertEqual(templates[TEMPLATE_ID].script, TEMPLATE_PATH)

    def test_configure_uses_the_fast_previz_render_profile(self):
        nodes = []
        for node in self.tree.body:
            if isinstance(node, ast.Assign) and any(isinstance(target, ast.Name) and target.id in {'EXPECTED', 'F_WIDE'} for target in node.targets):
                nodes.append(node)
            if isinstance(node, ast.FunctionDef) and node.name == 'configure':
                nodes.append(node)
        namespace = {}
        exec(compile(ast.Module(body=nodes, type_ignores=[]), str(TEMPLATE_PATH), 'exec'), namespace)
        scene = SimpleNamespace(
            cycles=SimpleNamespace(),
            render=SimpleNamespace(image_settings=SimpleNamespace(), ffmpeg=SimpleNamespace()),
            view_settings=SimpleNamespace(),
            frame_set=Mock(),
        )

        namespace['configure'](scene, Path('/tmp/result.mp4'))

        self.assertEqual(namespace['EXPECTED'], {'width': 720, 'height': 1280, 'fps': 24, 'frames': 216, 'engine': 'CYCLES'})
        self.assertEqual(scene.cycles.samples, 1)
        self.assertFalse(scene.cycles.use_denoising)
        self.assertFalse(scene.cycles.use_adaptive_sampling)
        self.assertEqual(scene.cycles.max_bounces, 0)
        self.assertEqual(scene.render.threads_mode, 'FIXED')
        self.assertEqual(scene.render.threads, 2)
        self.assertFalse(scene.render.use_persistent_data)
        self.assertEqual(scene.render.ffmpeg.constant_rate_factor, 'MEDIUM')
        self.assertEqual(scene.render.ffmpeg.ffmpeg_preset, 'REALTIME')
        self.assertEqual(scene.render.resolution_x, 720)
        self.assertEqual(scene.render.resolution_y, 1280)
        self.assertEqual(scene.render.fps, 24)
        self.assertEqual(scene.frame_end, 216)

    def test_preview_does_not_override_the_fast_sample_count(self):
        main = next(node for node in self.tree.body if isinstance(node, ast.FunctionDef) and node.name == 'main')
        samples = [
            node.value.value
            for node in ast.walk(main)
            if isinstance(node, ast.Assign)
            and isinstance(node.value, ast.Constant)
            and any(isinstance(target, ast.Attribute) and target.attr == 'samples' for target in node.targets)
        ]
        self.assertEqual(samples, [1])


if __name__ == '__main__':
    unittest.main()
