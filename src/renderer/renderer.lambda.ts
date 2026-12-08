// The renderer: read latest.json from the data bucket, validate it, and write
// every page plus the root index to the site bucket.
//
// Invoked by the S3 event on the data bucket's latest key. It ignores the
// event and reads latest.json by key, which is also what makes a manual
// re-render a plain `aws lambda invoke` with no payload. S3 delivers at least
// once, so a duplicate event can render twice; that is harmless, because the
// same snapshot renders the same bytes.
//
// It reads only from the data bucket and writes only to the site bucket, and
// the event fires only on the data bucket. That split is what keeps a render
// from triggering another: if this ever wrote to the data bucket, or the event
// moved to the site bucket, every render would start the next.
//
// There is no try/catch on purpose. The renderer error alarm counts thrown
// errors, and a failed render is otherwise invisible: the previous pages stay
// up looking fine.
import {
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { renderSite } from './render';
import { validateAndResolve } from '../config/validate';
import { config } from '../config/weather.config';
import { ENV, requireEnv } from '../shared/env';
import { SnapshotSchema } from '../shared/model';

// The backstop. The renderer reads config.pages and the interval directly, so
// the resolved result isn't needed here; the call is for the check.
validateAndResolve(config);

// Set by the stack.
const DATA_BUCKET = requireEnv(ENV.dataBucket);
const LATEST_KEY = requireEnv(ENV.latestKey);
const SITE_BUCKET = requireEnv(ENV.siteBucket);

// Short, so a page expires from CloudFront and browsers on its own without
// per-render invalidations. The distribution's cache policy honors it.
const CACHE_CONTROL = 'max-age=300';

// Created once per cold start, so warm invocations reuse its connections.
const s3 = new S3Client({});

const readSnapshot = async () => {
  const { Body } = await s3.send(
    new GetObjectCommand({ Bucket: DATA_BUCKET, Key: LATEST_KEY }),
  );

  // The SDK types Body as optional. A successful GetObject always has one, but
  // a check states that assumption where a non-null assertion would hide it.
  if (Body === undefined) {
    throw new Error(`s3://${DATA_BUCKET}/${LATEST_KEY} returned no body`);
  }

  // The renderer's runtime boundary: whatever is in the bucket is parsed
  // against the same schema render-once uses.
  return SnapshotSchema.parse(JSON.parse(await Body.transformToString()));
};

export const handler = async (): Promise<void> => {
  const snapshot = await readSnapshot();

  // Every object is rendered before any is written, so a page that can't be
  // rendered throws here and leaves the previous site untouched.
  const objects = renderSite({
    pages: config.pages,
    snapshot,
    // The second of the fetch interval's two consumers, the first being the
    // stack's schedule.
    intervalMinutes: config.schedule.intervalMinutes,
  });

  // No ordering between pages, so the writes go out together. A failed one
  // can leave some pages updated and others stale; each page is still one
  // whole render, and the throw raises the alarm.
  await Promise.all(
    objects.map(({ key, markup }) =>
      s3.send(
        new PutObjectCommand({
          Bucket: SITE_BUCKET,
          Key: key,
          Body: markup,
          // Without it S3 stores binary/octet-stream and browsers download
          // the page. The SDK encodes a string body as UTF-8.
          ContentType: 'text/html; charset=utf-8',
          CacheControl: CACHE_CONTROL,
        }),
      ),
    ),
  );

  console.log(
    `Rendered ${objects.length} objects from the snapshot fetched at ${snapshot.fetchedAt}`,
  );
};
