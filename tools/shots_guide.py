import sys, re, pathlib
from playwright.sync_api import sync_playwright
repo, out = sys.argv[1], sys.argv[2]
LANG = sys.argv[3] if len(sys.argv) > 3 else 'ja'
NAME = {'ja': 'さくら', 'en': 'Sakura', 'th': 'Sakura', 'vi': 'Sakura'}[LANG]
html = pathlib.Path(repo + '/test/cleaning.html').read_text(encoding='utf-8')
fake = pathlib.Path('/home/claude/tools/fake_supabase.js').read_text(encoding='utf-8').replace("name: 'シード', lang: 'th'", "name: '" + NAME + "', lang: '" + LANG + "'")
css = pathlib.Path(repo + '/test/css/cleaning.css').read_text(encoding='utf-8')
js = pathlib.Path(repo + '/test/js/cleaning.js').read_text(encoding='utf-8')
html = re.sub(r'<script src="https://cdn[^>]*></script>\s*<script src="js/config[^>]*></script>', lambda m: '<script>' + fake + '</script>', html)
html = re.sub(r'<script src="js/cleaning[^>]*></script>', lambda m: '<script>' + js + '</script>', html)
html = re.sub(r'<link rel="stylesheet" href="css/cleaning[^>]*>', lambda m: '<style>' + css + '</style>', html)
pathlib.Path(out + '/t.html').write_text(html, encoding='utf-8')
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    pg = b.new_page(viewport={'width': 390, 'height': 760}, device_scale_factor=2)
    pg.goto('file://' + out + '/t.html#seed'); pg.wait_for_timeout(700)
    pg.locator('#v-cleaner').click(); pg.wait_for_timeout(300)
    # hide the owner's header so it looks like the cleaner's screen in LINE
    pg.add_style_tag(content='header, .test-banner, .proto { display:none !important; }')
    def shot(name):
        pg.wait_for_timeout(250); pg.screenshot(path=out + '/' + name + '.png')
    tabs = pg.locator('.ctabs button')
    tabs.nth(0).click(); pg.evaluate('window.scrollTo(0,0)'); shot('1-today')
    cards = pg.locator('.job')
    cards.nth(0).screenshot(path=out + '/1a-request-card.png')
    cards.nth(1).screenshot(path=out + '/1b-start-card.png')
    pg.locator('.job').nth(0).locator('button').last.click(); shot('3-time')
    pg.locator('.sheet .btn.ghost').last.click(); pg.wait_for_timeout(200)
    BEF = {'ja': 'Before', 'en': 'before', 'th': 'ส่งรูปก่อน', 'vi': 'Gửi ảnh trước'}[LANG]
    pg.get_by_role('button', name=re.compile(BEF)).first.click(); shot('4-before')
    pg.locator('.sheet .btn.ghost').last.click(); pg.wait_for_timeout(200)
    tabs.nth(1).click(); pg.evaluate('window.scrollTo(0,0)'); shot('2-jobs')
    tabs.nth(2).click(); pg.locator('.g-props button').last.click(); pg.evaluate('window.scrollTo(0,0)'); shot('5-howto')
    tabs.nth(3).click(); pg.evaluate('window.scrollTo(0,0)'); shot('6-pay')
