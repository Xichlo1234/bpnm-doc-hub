import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DocumentViewer } from '../src/client/src/components/DocumentViewer';
import { translations } from '../src/client/src/i18n';
import { prefersNativePdf } from '../src/client/src/utils/mobileDevice';

vi.mock('../src/client/src/context/LanguageContext.tsx', () => ({
  useLanguage: () => ({ t: translations.vi, tf: vi.fn() }),
}));

const desktop = { userAgent: 'Chrome', platform: 'Win32', maxTouchPoints: 0 };
const android = { userAgent: 'Mozilla/5.0 (Linux; Android 14)', platform: 'Linux', maxTouchPoints: 5 };
const ipad = { userAgent: 'Mozilla/5.0 (Macintosh)', platform: 'MacIntel', maxTouchPoints: 5 };

describe('Chọn cách xem PDF', () => {
  it.each([
    [android, 1200, true], [ipad, 1024, true], [{ ...desktop, userAgent: 'iPhone' }, 844, true],
    [desktop, 720, true], [desktop, 721, false], [{ ...ipad, maxTouchPoints: 0 }, 1920, false],
    [{ ...desktop, maxTouchPoints: 10 }, 1920, false],
  ] as const)('phân loại thiết bị và chiều rộng %o, %d', (device, width, expected) => {
    expect(prefersNativePdf(device, width)).toBe(expected);
  });

  afterEach(() => vi.unstubAllGlobals());
  function render(device: typeof desktop, width: number) {
    vi.stubGlobal('window', { navigator: device, innerWidth: width });
    return renderToStaticMarkup(createElement(DocumentViewer, {
      fileKey: 'uploads/123.pdf', fileName: 'Bien-ban.pdf', fileType: 'application/pdf', fileSize: 2048,
      title: 'Biên bản', onTriggerUpload: vi.fn(),
    }));
  }
  it('hiện tên, dung lượng và hai liên kết trực tiếp trên Android', () => {
    const html = render(android, 390);
    expect(html).not.toMatch(/<(object|iframe)\b/);
    expect(html).toContain('Bien-ban.pdf');
    expect(html).toContain('2.0 KB');
    expect(html).toMatch(/href="\/api\/files\/uploads\/123.pdf" target="_blank" rel="noopener noreferrer"[^>]*>.*?Xem PDF<\/a>/s);
    expect(html).toMatch(/href="\/api\/files\/uploads\/123.pdf\?download=1" download="Bien-ban.pdf"[^>]*>.*?Tải về<\/a>/s);
    expect(html).toContain(translations.vi.replaceFile);
  });
  it('giữ object và iframe dự phòng trên máy tính', () => {
    const html = render(desktop, 1920);
    expect(html).toContain('<object data="/api/files/uploads/123.pdf#toolbar=1');
    expect(html).toContain('<iframe src="/api/files/uploads/123.pdf#toolbar=1"');
    expect(html).not.toContain('mobile-pdf-actions');
  });
});
