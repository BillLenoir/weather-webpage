import { App } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { site as projectSite, SiteConfig } from '../src/config/site.config';
import {
  config as projectConfig,
  WeatherConfig,
} from '../src/config/weather.config';
import { ENV } from '../src/shared/env';
import { WeatherWebpageStack } from '../src/weather-stack';
import { makeSite } from './fixtures/site-config';
import { makeConfig } from './fixtures/weather-config';

interface StackInput {
  config?: WeatherConfig;
  site?: SiteConfig;
}

const buildStack = ({
  config = makeConfig(),
  site = makeSite(),
}: StackInput = {}): WeatherWebpageStack =>
  new WeatherWebpageStack(new App(), 'Test', {
    env: { account: site.account, region: site.region },
    config,
    site,
  });

const synth = (input?: StackInput): Template =>
  Template.fromStack(buildStack(input));

describe('WeatherWebpageStack', () => {
  // Guards the synth-time call to validateAndResolve. The project config is
  // valid, so without this nothing would fail if that call were removed as
  // redundant, and a bad config would surface as a Lambda init error after a
  // green deploy instead.
  it('rejects an invalid config at synth', () => {
    expect(() => buildStack({ config: makeConfig({ pages: [] }) })).toThrow(
      /Invalid weather config/,
    );
  });

  it('synthesizes from a valid fixture config', () => {
    expect(() => synth()).not.toThrow();
  });
});

describe('buckets', () => {
  // Written over every bucket, not one by logical ID, so the data bucket is
  // held to the same rules when it lands. The RETAIN switch before go-live is
  // meant to break the deletion test for the data bucket.
  const template = synth();
  const bucketIds = Object.keys(template.findResources('AWS::S3::Bucket'));

  // A logical ID is derived from the construct path, so this fails if a
  // construct or its Bucket is renamed or re-parented — the change that would
  // replace the bucket on the next deploy.
  it.each(['SiteDeliveryBucket', 'DataPipelineBucket'])(
    'keeps %s at its permanent construct path',
    (path) => {
      expect(bucketIds).toContainEqual(
        expect.stringMatching(new RegExp(`^${path}[0-9A-F]{8}$`)),
      );
    },
  );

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

describe('site delivery', () => {
  // Not the fixture's defaults, so a hard-coded hostname can't pass.
  const template = synth({
    site: makeSite({ domainName: 'example.org', subdomain: 'sub' }),
  });

  it('requests a DNS-validated certificate for the hostname', () => {
    template.hasResourceProperties('AWS::CertificateManager::Certificate', {
      DomainName: 'sub.example.org',
      ValidationMethod: 'DNS',
      DomainValidationOptions: [
        { DomainName: 'sub.example.org', HostedZoneId: Match.anyValue() },
      ],
    });
  });

  const onlyId = (type: string): string => {
    const ids = Object.keys(template.findResources(type));
    expect(ids).toHaveLength(1);
    return ids[0];
  };
  const distributionId = onlyId('AWS::CloudFront::Distribution');

  it('serves the hostname with its certificate', () => {
    template.hasResourceProperties('AWS::CloudFront::Distribution', {
      DistributionConfig: {
        Aliases: ['sub.example.org'],
        ViewerCertificate: {
          AcmCertificateArn: {
            Ref: onlyId('AWS::CertificateManager::Certificate'),
          },
        },
      },
    });
  });

  it('redirects to HTTPS, honors Cache-Control and rewrites index URIs', () => {
    template.hasResourceProperties('AWS::CloudFront::Distribution', {
      DistributionConfig: {
        DefaultCacheBehavior: {
          ViewerProtocolPolicy: 'redirect-to-https',
          // The managed CachingOptimized policy.
          CachePolicyId: '658327ea-f89d-4fab-a63d-7e88639e58f6',
          FunctionAssociations: [
            {
              EventType: 'viewer-request',
              FunctionARN: {
                'Fn::GetAtt': [
                  onlyId('AWS::CloudFront::Function'),
                  'FunctionARN',
                ],
              },
            },
          ],
        },
      },
    });
  });

  it.each(['A', 'AAAA'])(
    'points an %s record for the hostname at the distribution',
    (type) => {
      template.hasResourceProperties('AWS::Route53::RecordSet', {
        Type: type,
        Name: 'sub.example.org.',
        AliasTarget: {
          DNSName: { 'Fn::GetAtt': [distributionId, 'DomainName'] },
        },
      });
    },
  );

  // The SourceArn condition is what stops any other distribution reading it.
  it('lets only this distribution read the site bucket', () => {
    template.hasResourceProperties('AWS::S3::BucketPolicy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Effect: 'Allow',
            Action: 's3:GetObject',
            Principal: { Service: 'cloudfront.amazonaws.com' },
            Condition: {
              StringEquals: {
                'AWS:SourceArn': {
                  'Fn::Join': ['', Match.arrayWith([{ Ref: distributionId }])],
                },
              },
            },
          }),
        ]),
      },
    });
  });
});

describe('data pipeline', () => {
  // Not the fixture's 60, so a schedule hard-coded to an hour can't pass.
  const template = synth({
    config: makeConfig({ schedule: { intervalMinutes: 30 } }),
  });
  const resources = template.toJSON().Resources;

  const onlyId = (type: string, props: object): string => {
    const ids = Object.keys(
      template.findResources(type, { Properties: props }),
    );
    expect(ids).toHaveLength(1);
    return ids[0];
  };

  // The template also holds the auto-delete and bucket-notification helper
  // Lambdas, so ours are found by the Description the generated constructs
  // set, and the buckets by construct path.
  const fetcherId = onlyId('AWS::Lambda::Function', {
    Description: 'src/fetcher/fetcher.lambda.ts',
  });
  const rendererId = onlyId('AWS::Lambda::Function', {
    Description: 'src/renderer/renderer.lambda.ts',
  });
  const bucketId = (path: string): string =>
    Object.keys(resources).find((id) =>
      new RegExp(`^${path}[0-9A-F]{8}$`).test(id),
    )!;
  const dataBucketId = bucketId('DataPipelineBucket');
  const siteBucketId = bucketId('SiteDeliveryBucket');

  const handlers = (): [string, string][] => [
    ['fetcher', fetcherId],
    ['renderer', rendererId],
  ];

  it.each(handlers())(
    'runs the %s at 256 MB, 30 s, arm64, Node 22',
    (_, id) => {
      expect(resources[id].Properties).toMatchObject({
        MemorySize: 256,
        Timeout: 30,
        Architectures: ['arm64'],
        Runtime: 'nodejs22.x',
      });
    },
  );

  // Both are invoked asynchronously, where Lambda's default is two retries.
  it.each(handlers())('never retries the %s', (_, id) => {
    template.hasResourceProperties('AWS::Lambda::EventInvokeConfig', {
      FunctionName: { Ref: id },
      MaximumRetryAttempts: 0,
    });
  });

  // Follows the function's own LoggingConfig, so this proves the function
  // writes to the explicit group, not just that one exists.
  it.each(handlers())(
    'logs the %s to a group kept a month and deleted on destroy',
    (_, id) => {
      const logGroupId = resources[id].Properties.LoggingConfig.LogGroup.Ref;

      expect(resources[logGroupId]).toMatchObject({
        Type: 'AWS::Logs::LogGroup',
        Properties: { RetentionInDays: 30 },
        DeletionPolicy: 'Delete',
      });
    },
  );

  // Bucket refs, not just names, so a function pointed at the wrong bucket
  // fails. Key values are literals: they're what the S3 event and the
  // handlers agree on.
  it('points the fetcher at the data bucket and its keys', () => {
    expect(resources[fetcherId].Properties.Environment.Variables).toMatchObject(
      {
        [ENV.dataBucket]: { Ref: dataBucketId },
        [ENV.latestKey]: 'latest.json',
        [ENV.historyPrefix]: 'history',
      },
    );
  });

  it('points the renderer at the data bucket, its latest key and the site bucket', () => {
    expect(
      resources[rendererId].Properties.Environment.Variables,
    ).toMatchObject({
      [ENV.dataBucket]: { Ref: dataBucketId },
      [ENV.latestKey]: 'latest.json',
      [ENV.siteBucket]: { Ref: siteBucketId },
    });
  });

  it('runs the fetcher on the config interval, without retries', () => {
    template.hasResourceProperties('AWS::Scheduler::Schedule', {
      ScheduleExpression: 'rate(30 minutes)',
      Target: {
        Arn: { 'Fn::GetAtt': [fetcherId, 'Arn'] },
        RetryPolicy: { MaximumRetryAttempts: 0 },
      },
    });
  });

  // The array is matched whole, so a second notification on the bucket fails.
  it('renders on any object created under the latest key', () => {
    template.hasResourceProperties('Custom::S3BucketNotifications', {
      BucketName: { Ref: dataBucketId },
      NotificationConfiguration: {
        LambdaFunctionConfigurations: [
          {
            Events: ['s3:ObjectCreated:*'],
            Filter: {
              Key: {
                FilterRules: [{ Name: 'prefix', Value: 'latest.json' }],
              },
            },
            LambdaFunctionArn: { 'Fn::GetAtt': [rendererId, 'Arn'] },
          },
        ],
      },
    });
  });

  // The render-loop guard. The S3 event fires on the data bucket, so a
  // renderer that could write there could trigger itself.
  it('gives the renderer no write access to the data bucket', () => {
    const roleId = resources[rendererId].Properties.Role['Fn::GetAtt'][0];
    const statements = Object.values(
      template.findResources('AWS::IAM::Policy', {
        Properties: { Roles: Match.arrayWith([{ Ref: roleId }]) },
      }),
    ).flatMap((policy) => policy.Properties.PolicyDocument.Statement);
    const writes = statements.filter((statement) =>
      [statement.Action]
        .flat()
        .some((action: string) => /^s3:(Put|Delete|Abort)/.test(action)),
    );

    // Non-vacuous: the renderer does write, to the site bucket.
    expect(writes.length).toBeGreaterThan(0);
    for (const statement of writes) {
      expect(JSON.stringify(statement.Resource)).not.toContain(dataBucketId);
    }
  });

  describe('deploy fetch', () => {
    // The fetcher's only version: the one the trigger tracks. A renderer
    // change replacing it can't be shown here (the bundles are fixed
    // assets), so that's checked on a real deploy.
    const versionId = onlyId('AWS::Lambda::Version', {
      FunctionName: { Ref: fetcherId },
    });
    const triggerId = onlyId('Custom::Trigger', {});
    const notificationsId = onlyId('Custom::S3BucketNotifications', {
      BucketName: { Ref: dataBucketId },
    });

    // Invoking the version, not the function, is what makes the trigger
    // re-run when the version is replaced.
    it('invokes the current fetcher version, synchronously', () => {
      expect(resources[triggerId].Properties).toMatchObject({
        HandlerArn: { Ref: versionId },
        InvocationType: 'RequestResponse',
      });
    });

    // Otherwise the fetch could run before the renderer's new code is live,
    // or, on a first deploy, before the notification that renders it exists.
    // A renderer-only change has to change the fetcher itself, or Lambda
    // refuses to publish the new version and the deploy fails. Matched by
    // value, since the variable's name is the construct's business.
    it("carries the renderer's code hash in the fetcher's configuration", () => {
      const rendererKey = resources[rendererId].Properties.Code.S3Key;

      expect(rendererKey).toMatch(/^[0-9a-f]{64}\.zip$/);
      expect(
        Object.values(resources[fetcherId].Properties.Environment.Variables),
      ).toContain(rendererKey);
    });

    it('runs after the renderer and the bucket notification', () => {
      expect(resources[triggerId].DependsOn).toEqual(
        expect.arrayContaining([rendererId, notificationsId]),
      );
    });

    it('deletes superseded fetcher versions', () => {
      expect(resources[versionId]).toMatchObject({
        DeletionPolicy: 'Delete',
        UpdateReplacePolicy: 'Delete',
      });
    });
  });
});

// Not a unit test of the stack but of the config this repo ships: the real
// values must produce a template, not only pass validation. A fork that breaks
// its own config sees this fail too, which is the point.
describe('the project config', () => {
  it('synthesizes the stack', () => {
    expect(() =>
      synth({ config: projectConfig, site: projectSite }),
    ).not.toThrow();
  });
});
