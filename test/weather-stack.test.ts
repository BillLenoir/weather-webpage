import { App } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import {
  config as projectConfig,
  WeatherConfig,
} from '../src/config/weather.config';
import { WeatherWebpageStack } from '../src/weather-stack';
import { makeConfig } from './fixtures/weather-config';

// A dummy account, so nothing here depends on site.config.ts.
const env = { account: '123456789012', region: 'us-east-1' };

const buildStack = (config: WeatherConfig): WeatherWebpageStack =>
  new WeatherWebpageStack(new App(), 'Test', { env, config });

const synth = (config: WeatherConfig): Template =>
  Template.fromStack(buildStack(config));

describe('WeatherWebpageStack', () => {
  // Guards the synth-time call to validateAndResolve. The project config is
  // valid, so without this nothing would fail if that call were removed as
  // redundant, and a bad config would surface as a Lambda init error after a
  // green deploy instead.
  it('rejects an invalid config at synth', () => {
    expect(() => buildStack(makeConfig({ pages: [] }))).toThrow(
      /Invalid weather config/,
    );
  });

  it('synthesizes from a valid fixture config', () => {
    expect(() => synth(makeConfig())).not.toThrow();
  });
});

describe('buckets', () => {
  // Written over every bucket, not one by logical ID, so the data bucket is
  // held to the same rules when it lands. The RETAIN switch before go-live is
  // meant to break the deletion test for the data bucket.
  const template = synth(makeConfig());
  const bucketIds = Object.keys(template.findResources('AWS::S3::Bucket'));

  // A logical ID is derived from the construct path, so this fails if
  // SiteDelivery or its Bucket is renamed or re-parented — the change that
  // would replace the bucket on the next deploy.
  it('keeps the site bucket at its permanent construct path', () => {
    expect(bucketIds).toContainEqual(
      expect.stringMatching(/^SiteDeliveryBucket[0-9A-F]{8}$/),
    );
  });

  it.each(bucketIds)('%s blocks all public access', (id) => {
    expect(template.toJSON().Resources[id].Properties).toMatchObject({
      PublicAccessBlockConfiguration: {
        BlockPublicAcls: true,
        BlockPublicPolicy: true,
        IgnorePublicAcls: true,
        RestrictPublicBuckets: true,
      },
    });
  });

  it.each(bucketIds)('%s denies requests without TLS', (id) => {
    template.hasResourceProperties('AWS::S3::BucketPolicy', {
      Bucket: { Ref: id },
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Effect: 'Deny',
            Condition: { Bool: { 'aws:SecureTransport': 'false' } },
          }),
        ]),
      },
    });
  });

  it.each(bucketIds)('%s is deleted, with its objects, on destroy', (id) => {
    expect(template.toJSON().Resources[id]).toMatchObject({
      DeletionPolicy: 'Delete',
      UpdateReplacePolicy: 'Delete',
    });
    template.hasResourceProperties('Custom::S3AutoDeleteObjects', {
      BucketName: { Ref: id },
    });
  });
});

// Not a unit test of the stack but of the config this repo ships: the real
// values must produce a template, not only pass validation. A fork that breaks
// its own config sees this fail too, which is the point.
describe('the project config', () => {
  it('synthesizes the stack', () => {
    expect(() => synth(projectConfig)).not.toThrow();
  });
});
