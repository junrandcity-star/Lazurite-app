"""Staff app: next-day request, adjusting, moved and "can you cover?" cards (fake staff-api)."""
import re, pathlib, sys
from playwright.sync_api import sync_playwright
repo = '/home/claude/lazurite-app'; out = '/home/claude/shots'
src = pathlib.Path(repo + '/tools/check_staff.py').read_text(encoding='utf-8')
FAKE = re.search(r'FAKE = r"""(.*?)"""', src, re.S).group(1)
FAKE = FAKE.replace("""    jobs: [""", """    jobs: [
      { id: 21, prop: 'Laughter', date: plus(4), co: plus(4), nextIn: plus(6), guests: 2, asg: [{ c: ME, st: 'wait', sent: today, shift: 0 }] },
      { id: 22, prop: 'Laughter', date: plus(8), co: plus(8), nextIn: plus(10), guests: 2, asg: [{ c: ME, st: 'adjust', sent: today, shift: 0, propDate: plus(9), propTime: '12:00' }] },
      { id: 23, prop: 'Pear Field', date: plus(6), co: plus(5), nextIn: plus(7), guests: 3, asg: [{ c: ME, st: 'ok', plan: '11:00', sent: today, shift: 1 }] },
      { id: 24, prop: 'Pear Field', date: plus(2), co: plus(2), nextIn: plus(2), guests: 3, asg: [{ c: ME, st: 'wait', sent: today, shift: 0, helper: true }] },""")
FAKE = FAKE.replace("if (b.action === 'ok') {", "if (b.action === 'next') { a(b.r).st = 'adjust'; a(b.r).propTime = b.t; a(b.r).propDate = plus(5); }\n      if (b.action === 'ok') {")
html = pathlib.Path(repo + '/test/staff.html').read_text(encoding='utf-8')
css = pathlib.Path(repo + '/test/css/cleaning.css').read_text(encoding='utf-8')
js = pathlib.Path(repo + '/test/js/cleaning.js').read_text(encoding='utf-8')
html = re.sub(r'<script src="https://static\.line-scdn[^>]*></script>\s*<script src="https://cdn[^>]*></script>\s*<script src="js/config[^>]*></script>', lambda m: FAKE, html)
html = re.sub(r'<script src="js/cleaning[^>]*></script>', lambda m: '<script>' + js + '</script>', html)
html = re.sub(r'<link rel="stylesheet" href="css/cleaning[^>]*>', lambda m: '<style>' + css + '</style>', html)
pathlib.Path(out + '/staff_nd.html').write_text(html, encoding='utf-8')
errors = []
lang = sys.argv[1] if len(sys.argv) > 1 else 'ja'
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    pg = b.new_page(viewport={'width': 390, 'height': 844})
    pg.on('pageerror', lambda e: errors.append(str(e)))
    pg.on('console', lambda m: errors.append(m.text) if m.type == 'error' else None)
    pg.goto('file://' + out + '/staff_nd.html?tab=jobs#' + lang); pg.wait_for_timeout(600)
    pg.screenshot(path=out + '/nd-jobs-' + lang + '.png', full_page=True)
    for c in pg.locator('.job').all(): print('CARD:', c.inner_text().replace('\n', ' | ')[:230])
    nb = pg.locator('.job.st-wait button:has-text("' + ('翌日なら行ける' if lang == 'ja' else 'ไปได้วันถัดไป') + '")')
    print('next buttons:', nb.count())
    nb.first.click(); pg.wait_for_timeout(200)
    pg.screenshot(path=out + '/nd-sheet-' + lang + '.png')
    print('SHEET:', pg.locator('.sheet').inner_text().replace('\n', ' | ')[:200])
    pg.locator('.sheet .times button').nth(2).click(); pg.locator('.sheet .big-ok').click(); pg.wait_for_timeout(600)
    print('calls:', pg.evaluate('__calls')[-2:])
    for c in pg.locator('.job').all(): print('AFTER:', c.inner_text().replace('\n', ' | ')[:160])
    pg.screenshot(path=out + '/nd-after-' + lang + '.png', full_page=True)
    b.close()
print('errors:', errors)
