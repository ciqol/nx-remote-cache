import { describe, expect, it } from 'vitest';
import { ConfigurationError } from './errors';
import { assertSupportedNx } from './nx-compat';

describe('assertSupportedNx', () => {
  it.each(['15.9.7', '16.10.0', '18.3.5', '19.8.14'])('accepts Nx %s with its default legacy cache mode', (version) =>
    expect(() => assertSupportedNx(version)).not.toThrow(),
  );

  it.each(['20.1.4', '20.7.2', '20.8.0', '20.8.4'])('accepts Nx %s with useLegacyCache', (version) => {
    expect(() => assertSupportedNx(version, { useLegacyCache: true })).not.toThrow();
  });

  it('rejects Nx below 15', () => {
    expect(() => assertSupportedNx('14.8.0')).toThrow(ConfigurationError);
  });

  it.each(['20.7.2', '20.8.0', '20.8.4'])('rejects Nx %s without the legacy cache opt-in', (version) => {
    expect(() => assertSupportedNx(version)).toThrow(/useLegacyCache/u);
  });

  it.each(['21.0.0-beta.8', '21.0.0', '22.0.0'])('rejects Nx %s because the required APIs were removed', (version) => {
    expect(() => assertSupportedNx(version, { useLegacyCache: true })).toThrow(/Nx 21 removed custom task runners and useLegacyCache/u);
  });
});
