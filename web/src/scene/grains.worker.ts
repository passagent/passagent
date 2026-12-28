import { grains, type GrainJob } from './grains'

self.onmessage = (e: MessageEvent<GrainJob>) => { const xy = grains(e.data); (self as unknown as Worker).postMessage({ id: e.data.id, xy }, [xy.buffer]) }
