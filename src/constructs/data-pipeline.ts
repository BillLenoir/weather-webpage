import { Duration, RemovalPolicy } from 'aws-cdk-lib';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as s3n from 'aws-cdk-lib/aws-s3-notifications';
import { Schedule, ScheduleExpression } from 'aws-cdk-lib/aws-scheduler';
import { LambdaInvoke } from 'aws-cdk-lib/aws-scheduler-targets';
import { Construct } from 'constructs';
import { FetcherFunction } from '../fetcher/fetcher-function';
import { RendererFunction } from '../renderer/renderer-function';
import { ENV } from '../shared/env';

// Keys in the data bucket, named once: the handlers get them as environment
// variables, and the S3 event filters on the latest key. The history prefix
// has no trailing slash; historyKey adds it.
const LATEST_KEY = 'latest.json';
const HISTORY_PREFIX = 'history';

export interface DataPipelineProps {
  /** The fetch interval, from config. Becomes the schedule's rate(). */
  readonly intervalMinutes: number;
  /** Where the renderer writes. Owned by SiteDelivery. */
  readonly siteBucket: s3.IBucket;
}

// Schedule → fetcher → data bucket → S3 event → renderer → site bucket. No
// direct invoke between the functions: the data bucket is the only thing they
// share. The construct ID and every ID below are permanent: renaming one
// replaces the resource.
export class DataPipeline extends Construct {
  constructor(scope: Construct, id: string, props: DataPipelineProps) {
    super(scope, id);

    // Same settings as the site bucket for now. History is disposable during
    // development; this moves to RETAIN (dropping autoDeleteObjects, which
    // requires DESTROY) before going live.
    const bucket = new s3.Bucket(this, 'Bucket', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      removalPolicy: RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
    });

    // Explicit, so they're tagged, expire, and go with a teardown. Lambda's
    // implicit /aws/lambda/<name> group would be none of those.
    const logGroup = (logId: string) =>
      new logs.LogGroup(this, logId, {
        retention: logs.RetentionDays.ONE_MONTH,
        removalPolicy: RemovalPolicy.DESTROY,
      });

    const common = {
      memorySize: 256,
      timeout: Duration.seconds(30),
      architecture: lambda.Architecture.ARM_64,
      // Both are invoked asynchronously (schedule, S3 event), so Lambda would
      // otherwise retry a thrown error twice. Every failure here is one a
      // retry would meet again; the alarm, not a retry, is the response.
      retryAttempts: 0,
    } satisfies lambda.FunctionOptions;

    const fetcher = new FetcherFunction(this, 'Fetcher', {
      ...common,
      logGroup: logGroup('FetcherLogs'),
      environment: {
        [ENV.dataBucket]: bucket.bucketName,
        [ENV.latestKey]: LATEST_KEY,
        [ENV.historyPrefix]: HISTORY_PREFIX,
      },
    });

    const renderer = new RendererFunction(this, 'Renderer', {
      ...common,
      logGroup: logGroup('RendererLogs'),
      environment: {
        [ENV.dataBucket]: bucket.bucketName,
        [ENV.latestKey]: LATEST_KEY,
        [ENV.siteBucket]: props.siteBucket.bucketName,
      },
    });

    bucket.grantPut(fetcher);
    // Object reads scoped to the one key the renderer uses. No write grant on
    // this bucket, ever: the S3 event fires here, so a renderer that could
    // write here could trigger itself.
    bucket.grantRead(renderer, LATEST_KEY);
    props.siteBucket.grantPut(renderer);

    // S3 filters by prefix and suffix only, so this is a prefix; nothing else
    // written starts with it. OBJECT_CREATED rather than only PUT, so copying a
    // history object onto latest.json re-renders that snapshot.
    bucket.addEventNotification(
      s3.EventType.OBJECT_CREATED,
      new s3n.LambdaDestination(renderer),
      { prefix: LATEST_KEY },
    );

    new Schedule(this, 'Schedule', {
      schedule: ScheduleExpression.rate(
        Duration.minutes(props.intervalMinutes),
      ),
      // The target's retries cover only failures to deliver the invocation,
      // and default to 185 over 24 hours.
      target: new LambdaInvoke(fetcher, { retryAttempts: 0 }),
    });
  }
}
