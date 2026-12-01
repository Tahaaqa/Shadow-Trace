import { Router } from "express";
import { authenticate } from "../middleware/authenticate";
import { requireRole } from "../middleware/requireRole";
import { changeUserRole, getSources, listAuditLogs, listUsers } from "../controllers/admin.controller";

const router = Router();

router.use(authenticate, requireRole("admin"));
router.get("/users", listUsers);
router.patch("/users/:id/role", changeUserRole);
router.get("/audit-logs", listAuditLogs);
router.get("/sources", getSources);

export default router;
