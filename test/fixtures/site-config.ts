import { SiteConfig } from '../../src/config/site.config';

// A dummy account and a reserved domain, so no test depends on site.config.ts.
export const makeSite = (overrides?: Partial<SiteConfig>): SiteConfig => ({
  account: '123456789012',
  region: 'us-east-1',
  domainName: 'example.com',
  subdomain: 'weather',
  projectName: 'test-project',
  copyrightOwner: 'Test Owner',
  ...overrides,
});
