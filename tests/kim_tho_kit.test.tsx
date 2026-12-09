import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { Button, IconButton, MenuButton, Segmented } from '../ui-kit/kim-tho/react';

const kit = fileURLToPath(new URL('../ui-kit/kim-tho/', import.meta.url));
const read = (file: string) => readFileSync(path.join(kit, file), 'utf8');

describe('Kim–Thổ UI kit', () => {
  it('ships only generic control classes and keeps Doc Hub styles in the client', () => {
    const families = /^(?:btn(?:--(?:primary|secondary|ghost|outline|danger|sm|md|lg))?|icon(?:--round)?|menu(?:-panel(?:--filter)?|-item)?|tabs?|count|segmented|segment|badge|nav(?:-top|-child|-label|-toggle-section)?|toolbar|tool|spinner|chevron|text-action|close|calendar-(?:trigger|icon|today)|day(?:--outside|--holiday)?)$/;
    const core = read('buttons.css');
    const exported = [...new Set(Array.from(core.matchAll(/\.kt-([\w-]+)/g), match => match[1]))];
    for (const name of exported) expect(name).toMatch(families);

    // The demo expands these short class names into kt-* classes on each sample.
    const demo = read('demo.html');
    const catalog = demo.split('const groups = [')[1].split('const states = [')[0];
    const samples = [...catalog.matchAll(/\[\s*'[^']+',\s*'([^']+)',\s*'[^']+'/g)];
    expect(samples.length).toBeGreaterThan(20);
    for (const [, classes] of samples) {
      for (const name of classes.split(' ').filter(s => !['active', 'active-section'].includes(s))) {
        expect(exported).toContain(name);
      }
    }
    const main = readFileSync(new URL('../src/client/src/main.tsx', import.meta.url), 'utf8');
    expect(main).toMatch(/import '[^']*kim-tho\/buttons\.css';\s*import '[^']*kim-tho-app-buttons\.css';/);
    const app = readFileSync(new URL('../src/client/styles/kim-tho-app-buttons.css', import.meta.url), 'utf8');
    for (const name of ['kt-account', 'kt-open-record', 'kt-settings-tab', 'kt-nav-upload', 'kt-import']) {
      expect(app).toContain('.' + name);
    }
  });

  it('only loads React and resources inside the copied kit', () => {
    const files = readdirSync(kit, { recursive: true, encoding: 'utf8' });
    for (const file of files.filter(f => /\.(?:tsx?|css|html)$/.test(f))) {
      const source = read(file);
      const imports = /(?:\bfrom\s*|\bimport\s*(?:\(\s*)?|\brequire\(\s*|@import\s+(?:url\()?|(?:src|href)=)["']([^"']+)["']/g;
      for (const [, specifier] of source.matchAll(imports)) {
        if (specifier === 'react' || specifier.startsWith('#')) continue;
        expect(specifier, file).not.toMatch(/^(?:[a-z]+:|\/)|(?:^|\/)src\//i);
        const target = path.relative(kit, path.resolve(kit, path.dirname(file), specifier));
        expect(target, file).not.toMatch(/^\.\.(?:[\\/]|$)/);
        if (/\.tsx?$/.test(file)) expect(specifier, file).toMatch(/^\./);
      }
    }
  });

  it('defines every consumed token and keeps the palette warm or neutral', () => {
    const tokens = read('tokens.css');
    for (const [, token] of (read('buttons.css') + read('tailwind-v4.css')).matchAll(/var\((--[\w-]+)/g)) {
      expect(token).toMatch(/^--kt-/);
      expect(tokens).toContain(token + ':');
    }
    expect(tokens).toContain("[data-theme='dark']");
    expect(tokens).not.toMatch(/\b(?:green|lime|blue|cyan|teal|aqua|navy|skyblue|royalblue|hsl|oklch|color)\b/i);
    // Silver may be cool, but its RGB channels stay close to neutral.
    for (const [literal, hex, rgb] of (tokens + read('buttons.css')).matchAll(/#([\da-f]{3,8})\b|rgba?\(([^)]+)\)/gi)) {
      const digits = hex?.length === 3 ? [...hex].map(ch => ch + ch).join('') : hex;
      const [r, g, b] = digits
        ? [0, 2, 4].map(i => parseInt(digits.slice(i, i + 2), 16))
        : rgb.split(',').slice(0, 3).map(Number);
      expect(Math.max(g, b) - r, literal).toBeLessThanOrEqual(18);
    }
  });

  it('renders native buttons with explicit size, accessible name and busy state', () => {
    const normal = renderToStaticMarkup(<Button type="submit" variant="secondary" size="lg" className="invoice">Lưu</Button>);
    expect(normal).toContain('type="submit"');
    expect(normal).toContain('class="kt-btn kt-btn--secondary kt-btn--lg invoice"');
    const busy = renderToStaticMarkup(<IconButton label="Thông báo" round loading>!</IconButton>);
    expect(busy).toContain('class="kt-icon kt-icon--round"');
    expect(busy).toContain('aria-label="Thông báo"');
    for (const html of [busy, renderToStaticMarkup(<Button loading>Lưu</Button>)]) {
      expect(html).toContain('disabled=""');
      expect(html).toContain('aria-busy="true"');
      expect(html).toContain('type="button"');
    }
  });

  it('connects a disclosure to its hidden panel and exposes selection on each segment', () => {
    const menu = renderToStaticMarkup(<MenuButton variant="create" label="Thêm" trigger="+"><button>Mới</button></MenuButton>);
    const id = menu.match(/aria-controls="([^"]+)"/)?.[1];
    expect(id).toBeTruthy();
    expect(menu).toContain('id="' + id + '"');
    expect(menu).toContain('class="kt-tool kt-btn--primary"');
    expect(menu).toContain('aria-expanded="false"');
    expect(menu).toContain('hidden=""');
    const segments = renderToStaticMarkup(<Segmented label="Tệp" value="link" onChange={vi.fn()}
      options={[{ value: 'link', label: 'Liên kết' }, { value: 'file', label: 'Tải lên', disabled: true }]} />);
    expect(segments).toContain('class="kt-segmented" role="group" aria-label="Tệp"');
    expect(segments).toContain('class="kt-segment" aria-pressed="true"');
    expect(segments).toContain('disabled="" aria-pressed="false"');
  });
});
