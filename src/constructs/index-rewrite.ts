// CloudFront Function source, run on every viewer request. A string because
// CloudFront takes source text, not a bundle; the tests evaluate it directly.
//
// - `/` and `/<slug>/` get `index.html` appended. The origin is S3's REST
//   endpoint, which has no index documents.
// - `/<slug>` redirects to `/<slug>/`. A dot in the last segment means a file,
//   which passes through.
//
// The redirect is absolute on purpose. A relative Location built from
// `//other.example/x` would send the reader to that host.
export const INDEX_REWRITE = `function handler(event) {
  const request = event.request;
  const uri = request.uri;

  if (uri.endsWith('/')) {
    request.uri = uri + 'index.html';
    return request;
  }

  const lastSegment = uri.slice(uri.lastIndexOf('/') + 1);
  if (!lastSegment.includes('.')) {
    return {
      statusCode: 301,
      statusDescription: 'Moved Permanently',
      headers: {
        location: {
          value: 'https://' + request.headers.host.value + uri + '/',
        },
      },
    };
  }

  return request;
}
`;
