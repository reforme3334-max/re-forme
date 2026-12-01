import 'dotenv/config';
import { createPushExpressApp } from '../server/pushRouter.ts';

const app = createPushExpressApp();

export default app;
