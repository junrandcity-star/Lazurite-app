# 清掃カードのスマートフォン表示の確認(返事なし・OK 2名など)
import re, pathlib, sys
from playwright.sync_api import sync_playwright
repo, out = '/home/claude/lazurite-app', '/home/claude/shots'
tag = sys.argv[1] if len(sys.argv) > 1 else 'now'
html = pathlib.Path(repo + '/test/cleaning.html').read_text(encoding='utf-8')
fake = pathlib.Path(repo + '/tools/fake_supabase_fix.js').read_text(encoding='utf-8')
fake = fake.replace("cleaning_assignments: [{ reservation_id: 101, cleaner_id: 'c1', job_date: plus(3), status: 'wait', sent_on: TODAY, auto: true, shift_days: 0 }],",
  "cleaning_assignments: [{ reservation_id: 101, cleaner_id: 'c1', job_date: plus(3), status: 'wait', sent_on: plus(-4), auto: true, shift_days: 0, remind_count: 1 },"
  " { reservation_id: 102, cleaner_id: 'c1', job_date: plus(7), status: 'ok', plan_time: '10:30', sent_on: plus(-1), auto: true, shift_days: 0 },"
  " { reservation_id: 102, cleaner_id: 'c2', job_date: plus(7), status: 'ok', plan_time: '10:30', sent_on: plus(-1), auto: false, shift_days: 0, fixed_at: 'x' }],")
css = pathlib.Path(repo + '/test/css/cleaning.css').read_text(encoding='utf-8')
js = pathlib.Path(repo + '/test/js/cleaning.js').read_text(encoding='utf-8')
html = re.sub(r'<script src="https://cdn[^>]*></script>\s*<script src="js/config[^>]*></script>', lambda m: '<script>' + fake + '</script>', html)
html = re.sub(r'<script src="js/cleaning[^>]*></script>', lambda m: '<script>' + js + '</script>', html)
html = re.sub(r'<link rel="stylesheet" href="css/cleaning[^>]*>', lambda m: '<style>' + css + '</style>', html)
pathlib.Path(out + '/m.html').write_text(html, encoding='utf-8')
errors = []
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    for w in (360, 390, 820):
        pg = b.new_page(viewport={'width': w, 'height': 1300}, device_scale_factor=2 if w < 500 else 1)
        pg.on('pageerror', lambda e: errors.append(str(e)))
        pg.goto('file://' + out + '/m.html'); pg.wait_for_timeout(800)
        pg.get_by_role('button', name=re.compile('^予定')).first.click(); pg.wait_for_timeout(300)
        if pg.get_by_role('button', name='リスト').count(): pg.get_by_role('button', name='リスト').first.click(); pg.wait_for_timeout(300)
        lst = pg.locator('.olist').first
        lst.screenshot(path=f'{out}/cards-{tag}-{w}.png')
        print(w, [round(x) for x in pg.locator('.ojob').evaluate_all('els => els.map(e => e.getBoundingClientRect().height)')])
        pg.close()
    b.close()
print('errors:', errors)
