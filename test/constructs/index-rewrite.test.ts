import { INDEX_REWRITE } from '../../src/constructs/index-rewrite';

// Evaluates the source CloudFront runs, so the string itself is under test.
const handler = new Function(`${INDEX_REWRITE}; return handler;`)();

const request = (uri: string) =>
  handler({
    request: { uri, headers: { host: { value: 'weather.example.com' } } },
  });

describe('INDEX_REWRITE', () => {
  it.each([
    ['/', '/index.html'],
    ['/page/', '/page/index.html'],
    ['/page/index.html', '/page/index.html'],
    ['/favicon.ico', '/favicon.ico'],
  ])('requests %s from the origin as %s', (uri, expected) => {
    expect(request(uri).uri).toBe(expected);
  });

  it.each([
    ['/page', 'https://weather.example.com/page/'],
    // Stays on this host, where a relative Location would leave it.
    ['//other.example/x', 'https://weather.example.com//other.example/x/'],
  ])('redirects %s to %s', (uri, location) => {
    expect(request(uri)).toMatchObject({
      statusCode: 301,
      headers: { location: { value: location } },
    });
  });
});
