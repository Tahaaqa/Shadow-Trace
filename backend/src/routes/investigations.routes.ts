import { Router } from "express";
import { authenticate } from "../middleware/authenticate";
import { requireRole } from "../middleware/requireRole";
import {
  createInvestigation,
  deleteInvestigation,
  getInvestigation,
  listInvestigations,
} from "../controllers/investigations.controller";
import { getEntity, getGraph } from "../controllers/graph.controller";
import { exportInvestigationReport, getInvestigationReport } from "../controllers/report.controller";
import { createScan, getInvestigationTimeline } from "../controllers/scan.controller";

const router = Router();

router.use(authenticate, requireRole("investigator"));
router.post("/", createInvestigation);
router.get("/", listInvestigations);
router.post("/:id/scan", createScan);
router.get("/:id/timeline", getInvestigationTimeline);
router.get("/:id/report", getInvestigationReport);
router.post("/:id/report/export", exportInvestigationReport);
router.get("/:id/graph", getGraph);
router.get("/:id/entities/:entityId", getEntity);
router.get("/:id", getInvestigation);
router.delete("/:id", deleteInvestigation);

export default router;
