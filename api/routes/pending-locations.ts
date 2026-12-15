import express, { Request, Response } from "express";
import { asyncHandler } from "api/lib/async-handler.js";
import { noStore } from "api/lib/no-store.js";
import { PendingLocationsController } from "../controllers/pending-locations-controller.js";

const router = express.Router();
// The queue holds the contact, the address and the photo that a person sent.
router.use(noStore);
const pendingLocationsController = new PendingLocationsController();

/**
 * @swagger
 * /pending-locations:
 *   get:
 *     summary: Retrieve a list of pending locations
 *     tags: [PendingLocations]
 *     security:
 *       - BearerAuth: []
 *     responses:
 *       200:
 *         description: A list of pending locations.
 *         content:
 *           application/json:
 *             schema:
 *               type: array
 *               items:
 *                 $ref: '#/components/schemas/PendingLocation'
 *       401:
 *         description: Missing, expired or invalid access token
 *       403:
 *         description: The access token has no admin role
 *       500:
 *         description: The database failed
 */
router.get(
	"/",
	asyncHandler(async (req: Request, res: Response) => {
		await pendingLocationsController.getAllPendingLocations(req, res);
	}),
);

/**
 * @swagger
 * /pending-locations:
 *   post:
 *     summary: Create a new pending location
 *     tags: [PendingLocations]
 *     parameters:
 *       - in: header
 *         name: Authorization
 *         required: false
 *         schema:
 *           type: string
 *         description: Bearer token from GitHub or Google. Omit it to use the session cookie.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/PendingLocationInput'
 *     responses:
 *       200:
 *         $ref: '#/components/responses/MessageResponse'
 *       401:
 *         description: Unauthorized or token expired
 *       409:
 *         description: The unique key of the pending location refused it. The migrations put id in that key, so a database built by prisma migrate deploy does not refuse a copy.
 *       500:
 *         description: The database failed. The location is not stored.
 */
router.post(
	"/",
	asyncHandler(async (req: Request, res: Response) => {
		await pendingLocationsController.createPendingLocation(req, res);
	}),
);

/**
 * @swagger
 * /pending-locations/{id}:
 *   delete:
 *     summary: Delete a pending location by id
 *     tags: [PendingLocations]
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: integer
 *     responses:
 *       200:
 *         $ref: '#/components/responses/MessageResponse'
 *       400:
 *         description: id is not a positive integer
 *       401:
 *         description: Missing, expired or invalid access token
 *       403:
 *         description: The access token has no admin role
 *       404:
 *         description: The pending location does not exist
 *       500:
 *         description: Error deleting the pending location
 */
router.delete(
	"/:id",
	asyncHandler(async (req: Request, res: Response) => {
		await pendingLocationsController.deletePendingLocation(req, res);
	}),
);

export default router;
