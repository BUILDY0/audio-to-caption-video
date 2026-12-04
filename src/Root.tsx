import { Composition } from 'remotion';
import { Video } from './Video';
import { demoProps, videoPropsSchema } from './schema';
import { getVideoMetadata } from './layout';
export const Root = () => (
  <Composition
    id="Audiogram"
    component={Video}
    {...getVideoMetadata(demoProps)}
    defaultProps={demoProps}
    schema={videoPropsSchema}
    calculateMetadata={({ props }) => ({ ...getVideoMetadata(props), props })}
  />
);
