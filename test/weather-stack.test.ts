import { App } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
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

// Not a unit test of the stack but of the config this repo ships: the real
// values must produce a template, not only pass validation. A fork that breaks
// its own config sees this fail too, which is the point.
describe('the project config', () => {
  it('synthesizes the stack', () => {
    expect(() => synth(projectConfig)).not.toThrow();
  });
});
