import { Composition } from 'remotion';
import { Video } from './Video';
import { demoProps, videoPropsDraftSchema } from './schema';
import { getVideoMetadata } from './layout';
export const Root = () => (
  <Composition
    id="Audiogram"
    component={Video}
    {...getVideoMetadata(demoProps)}
    defaultProps={demoProps}
    schema={videoPropsDraftSchema}
    calculateMetadata={({ props }) => ({ ...getVideoMetadata(props), props })}
  />
);
