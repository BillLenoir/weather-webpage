import { Stack, StackProps } from 'aws-cdk-lib';
import { Construct } from 'constructs';
import { SiteConfig } from './config/site.config';
import { validateAndResolve } from './config/validate';
import { WeatherConfig } from './config/weather.config';
import { DataPipeline } from './constructs/data-pipeline';
import { SiteDelivery } from './constructs/site-delivery';

export interface WeatherWebpageStackProps extends StackProps {
  /**
   * The config the stack builds from: validated here, and the source of the
   * schedule interval. main.ts passes the real one; tests pass fixtures.
   *
   * A test seam, not a way to deploy a different config. The handlers import
   * weather.config.ts themselves and esbuild bundles it, so the pages always
   * render from that file whatever is passed here. In a real deploy the two
   * are the same module and can't diverge.
   */
  readonly config: WeatherConfig;
  /** Where the site is served. A test seam, like `config`. */
  readonly site: SiteConfig;
}

export class WeatherWebpageStack extends Stack {
  constructor(scope: Construct, id: string, props: WeatherWebpageStackProps) {
    super(scope, id, props);

    // The build-time guard. Nothing in WeatherConfig arrives at runtime, so
    // this is what makes a bad config fail `npx projen build`, CI and
    // `cdk deploy` instead of becoming a Lambda init error after a deploy that
    // reported success. The result is discarded on purpose: the resolved
    // locations and forecast depth are handler concerns, and the stack needs
    // only the schedule interval. The handlers call this again at startup as a
    // backstop. Removing this as redundant removes the only check that runs
    // before deploy.
    validateAndResolve(props.config);

    // First, because the pipeline takes its bucket as a prop.
    const delivery = new SiteDelivery(this, 'SiteDelivery', {
      domainName: props.site.domainName,
      subdomain: props.site.subdomain,
    });

    new DataPipeline(this, 'DataPipeline', {
      intervalMinutes: props.config.schedule.intervalMinutes,
      siteBucket: delivery.bucket,
    });
  }
}
