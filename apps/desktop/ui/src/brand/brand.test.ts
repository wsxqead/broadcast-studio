import { describe, expect, it } from 'vitest';
import product from '../../../product.json';
import { BRAND_COLOR, BRAND_NAME_EN, BRAND_NAME_KO } from './brand';

describe('brand (D-92)', () => {
  it('user-visible names are Onframe / 온프레임', () => {
    expect(BRAND_NAME_EN).toBe('Onframe');
    expect(BRAND_NAME_KO).toBe('온프레임');
  });
  it('brand colours are the confirmed ones', () => {
    expect(BRAND_COLOR).toEqual({ dark: '#4A67FF', light: '#2845F5' });
  });
  it('internal identifiers are unchanged (data/credential/install names)', () => {
    expect(product.name).toBe('Broadcast Studio');
    expect(product.id).toBe('broadcast-studio');
    expect(product.installDirName).toBe('Broadcast Studio');
  });
});
