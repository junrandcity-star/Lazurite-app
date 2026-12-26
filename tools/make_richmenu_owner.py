"""Draw the owners' LINE rich menu images (2500x843): owner (3 buttons) and owner-staff (4 buttons, for an owner who also cleans)."""
import pathlib, sys
from playwright.sync_api import sync_playwright
out = pathlib.Path(sys.argv[1]); out.mkdir(parents=True, exist_ok=True)
BTN = {
    'clean': ('清掃<br>スケジュール', '#1d4f91', '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4M8 14l2 2 4-4"/>'),
    'board': ('運営<br>ボード', '#1d4f91', '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>'),
    'review': ('レビュー<br>分析', '#1d4f91', '<path d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z"/>'),
    'staff': ('清掃員の<br>画面', '#c2410c', '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4.4 3.6-8 8-8s8 3.6 8 8"/>'),
}
SETS = {'owner': ['clean', 'board', 'review'], 'owner-staff': ['clean', 'board', 'review', 'staff']}
page = """<!doctype html><html><head><meta charset=utf-8><style>
html,body{margin:0;width:2500px;height:843px;background:#fff;font-family:'Noto Sans CJK JP','DejaVu Sans',sans-serif}
.g{display:grid;grid-template-columns:repeat(%d,minmax(0,1fr));height:843px}
.b{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:34px;border-right:6px solid #e3e8ef;background:#f6f8fb}
.b:last-child{border-right:0}
.i{width:270px;height:270px;border-radius:70px;display:grid;place-items:center;color:#fff}
.i svg{width:170px;height:170px}
.t{font-size:%dpx;font-weight:700;color:#18202c;text-align:center;line-height:1.12;padding:0 20px}
.s{font-size:58px;color:#5b6676;font-weight:700;margin-top:-20px}
</style></head><body><div class=g>%s</div></body></html>"""
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    pg = b.new_page(viewport={'width': 2500, 'height': 843})
    for name, keys in SETS.items():
        cells = ''.join(f'<div class=b><div class=i style="background:{BTN[k][1]}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">{BTN[k][2]}</svg></div><div class=t>{BTN[k][0]}</div></div>' for k in keys)
        pg.set_content(page % (len(keys), 104 if len(keys) == 3 else 96, cells)); pg.wait_for_timeout(200)
        f = out / f'richmenu-{name}.png'
        pg.screenshot(path=str(f), clip={'x': 0, 'y': 0, 'width': 2500, 'height': 843})
        print(name, f.stat().st_size)
    b.close()
