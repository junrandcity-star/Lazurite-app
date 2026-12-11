import sys, re, pathlib
from playwright.sync_api import sync_playwright
repo, out = '/home/claude/lazurite-app', '/home/claude/shots'
html = pathlib.Path(repo + '/test/cleaning.html').read_text(encoding='utf-8')
fake = pathlib.Path('/home/claude/tools/fake_supabase.js').read_text(encoding='utf-8')
css = pathlib.Path(repo + '/test/css/cleaning.css').read_text(encoding='utf-8')
js = pathlib.Path(repo + '/test/js/cleaning.js').read_text(encoding='utf-8')
html = re.sub(r'<script src="https://cdn[^>]*></script>\s*<script src="js/config[^>]*></script>', lambda m: '<script>' + fake + '</script>', html)
html = re.sub(r'<script src="js/cleaning[^>]*></script>', lambda m: '<script>' + js + '</script>', html)
html = re.sub(r'<link rel="stylesheet" href="css/cleaning[^>]*>', lambda m: '<style>' + css + '</style>', html)
pathlib.Path(out + '/o.html').write_text(html, encoding='utf-8')
errors = []
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    pg = b.new_page(viewport={'width': 820, 'height': 1100})
    pg.on('pageerror', lambda e: errors.append(str(e)))
    pg.on('console', lambda m: errors.append(m.text) if m.type == 'error' and 'ERR_' not in m.text else None)
    for h in ['adj', 'adj-asked']:
        pg.goto('file://' + out + '/o.html#' + h); pg.reload(); pg.wait_for_timeout(800)
        pg.get_by_role('button', name=re.compile('^予定')).first.click(); pg.wait_for_timeout(300)
        if pg.get_by_role('button', name='リスト').count(): pg.get_by_role('button', name='リスト').first.click(); pg.wait_for_timeout(300)
        cards = pg.locator('.ojob').filter(has_text='調整中')
        print(h, 'adj cards:', cards.count())
        if cards.count(): print(' ', cards.first.inner_text().replace('\n', ' | ')[:400])
        moved = pg.locator('.ojob').filter(has_text='の翌日の清掃')
        print(' moved:', moved.first.inner_text().replace('\n', ' | ')[:200] if moved.count() else 'NONE')
        pg.screenshot(path=out + '/o-' + h + '.png', full_page=False)
    pg.locator('.ojob').filter(has_text='調整中').first.get_by_role('button', name='翌日でOK').click(); pg.wait_for_timeout(600)
    print('rpc:', [c for c in pg.evaluate('__calls') if c.get('rpc') == 'cleaning_decide'])
    print('flash:', pg.locator('.flash, .ok-flash').first.inner_text() if pg.locator('.flash, .ok-flash').count() else '')
    print('after: adj cards', pg.locator('.ojob').filter(has_text='調整中').count())
    b.close()
print('errors:', errors)
