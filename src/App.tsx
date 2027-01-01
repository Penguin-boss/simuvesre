import { lazy } from 'react';
import { Route, Routes } from 'react-router-dom';
import { AiStatusProvider } from './lib/aiStatus';
import { Layout } from './components/Layout';
import { pageLoaders } from './lib/routes';

const Landing = lazy(pageLoaders.landing);
const Studio = lazy(pageLoaders.studio);
const Lab = lazy(pageLoaders.lab);
const Compare = lazy(pageLoaders.compare);
const Library = lazy(pageLoaders.library);
const MyExperiments = lazy(pageLoaders.experiments);
const Demo = lazy(pageLoaders.demo);
const About = lazy(pageLoaders.about);
const NotFound = lazy(pageLoaders.notFound);

export default function App() {
  return (
    <AiStatusProvider>
      <Routes>
        <Route element={<Layout />}>
          <Route index element={<Landing />} />
          <Route path="/studio" element={<Studio />} />
          <Route path="/library" element={<Library />} />
          <Route path="/lab/:simulationId" element={<Lab />} />
          <Route path="/compare/:simulationId" element={<Compare />} />
          <Route path="/experiments" element={<MyExperiments />} />
          <Route path="/demo" element={<Demo />} />
          <Route path="/about" element={<About />} />
          <Route path="*" element={<NotFound />} />
        </Route>
      </Routes>
    </AiStatusProvider>
  );
}
