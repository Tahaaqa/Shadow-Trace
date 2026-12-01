import { Router } from "express";
import { authenticate } from "../middleware/authenticate";
import { requireRole } from "../middleware/requireRole";
import {
  createInvestigation,
  deleteInvestigation,
  getInvestigation,
  listInvestigations,
} from "../controllers/investigations.controller";

const router = Router();

router.use(authenticate, requireRole("investigator"));
router.post("/", createInvestigation);
router.get("/", listInvestigations);
router.get("/:id", getInvestigation);
router.delete("/:id", deleteInvestigation);

export default router;
