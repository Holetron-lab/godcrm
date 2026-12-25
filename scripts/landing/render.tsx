import { renderToStaticMarkup } from 'react-dom/server';
import { StaticRouter } from 'react-router-dom';
import { LandingView } from './view';

export const render = () => renderToStaticMarkup(
  <StaticRouter location="/?lang=en"><LandingView /></StaticRouter>
);
