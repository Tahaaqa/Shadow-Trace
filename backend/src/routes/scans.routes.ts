import { Router } from "express";
import { authenticate } from "../middleware/authenticate";
import { requireRole } from "../middleware/requireRole";
import { apiRateLimiter } from "../middleware/rateLimit";
import { getScanById } from "../controllers/scan.controller";

const router = Router();

router.use(authenticate, requireRole("investigator"), apiRateLimiter);
router.get("/:id", getScanById);

export default router;
