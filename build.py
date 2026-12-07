#!/usr/bin/env python3
"""Builds index.html from template.html + questions.json (questions are verbatim from the GHL survey)."""
import json, pathlib
root = pathlib.Path(__file__).parent
API = 'https://jv-intake.julianhierro.workers.dev'
q = json.loads((root / 'questions.json').read_text())
out = (root / 'template.html').read_text().replace('/*QUESTIONS*/', json.dumps(q, ensure_ascii=False)).replace('/*API*/', json.dumps(API))
(root / 'index.html').write_text(out)
print('index.html built:', sum(len(s['questions']) for s in q['steps']), 'items in', len(q['steps']), 'steps')
