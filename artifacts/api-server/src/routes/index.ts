import { Router, type IRouter } from "express";
import adminRouter from "./admin";
import committeeRouter from "./committee";
import healthRouter from "./health";

const router: IRouter = Router();

router.use(healthRouter);
router.use(committeeRouter);
router.use(adminRouter);

export default router;
