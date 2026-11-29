type BrowserDevice = Pick<Navigator, 'userAgent' | 'platform' | 'maxTouchPoints'>;

export function mobileOS(device: BrowserDevice): 'ios' | 'android' | undefined {
  if (/iPad|iPhone|iPod/i.test(device.userAgent) || (device.platform === 'MacIntel' && device.maxTouchPoints > 1)) {
    return 'ios';
  }
  if (/Android/i.test(device.userAgent)) return 'android';
}

export function prefersNativePdf(device: BrowserDevice, viewportWidth: number): boolean {
  return !!mobileOS(device) || viewportWidth <= 720;
}
