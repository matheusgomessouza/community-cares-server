import express, { Request, Response } from "express";
import { asyncHandler } from "api/lib/async-handler.js";
import { LocationsController } from "../controllers/locations-controller.js";

const router = express.Router();
const locationsController = new LocationsController();

/**
 * @swagger
 * /locations:
 *   get:
 *     summary: Retrieve a list of locations
 *     description: Retrieve a list of all approved locations from the database.
 *     tags: [Locations]
 *     responses:
 *       200:
 *         description: A list of locations.
 *         content:
 *           application/json:
 *             schema:
 *               type: array
 *               items:
 *                 $ref: '#/components/schemas/Location'
 *       500:
 *         description: The database failed
 */
router.get(
	"/",
	asyncHandler(async (_: Request, res: Response) => {
		await locationsController.getLocations(res);
	}),
);

/**
 * @swagger
 * /locations:
 *   post:
 *     summary: Approve a pending location and create it in locations
 *     tags: [Locations]
 *     security:
 *       - BearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/ApproveLocationInput'
 *     responses:
 *       201:
 *         $ref: '#/components/responses/MessageResponse'
 *       400:
 *         description: id is not a positive integer, image_url does not come from POST /uploads, or coords is not a point of CoordinatesInput
 *       401:
 *         description: Missing, expired or invalid access token
 *       403:
 *         description: The access token has no admin role
 *       404:
 *         description: The pending location of this id does not exist
 *       409:
 *         description: A location with the same name, address and coords exists
 *       500:
 *         description: The database failed. The location is not published, and the pending location stays.
 */
router.post(
	"/",
	asyncHandler(async (req: Request, res: Response) => {
		await locationsController.createLocation(req, res);
	}),
);

/**
 * @swagger
 * /locations:
 *   patch:
 *     summary: Update a single field of a location
 *     tags: [Locations]
 *     security:
 *       - BearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/UpdateLocationFieldInput'
 *     responses:
 *       200:
 *         $ref: '#/components/responses/MessageResponse'
 *       400:
 *         description: field.id is not a positive integer, field.type is not an editable column, image_url does not come from POST /uploads, or the new coords is not a point of CoordinatesInput
 *       401:
 *         description: Missing, expired or invalid access token
 *       403:
 *         description: The access token has no admin role
 *       404:
 *         description: The location does not exist
 *       409:
 *         description: Another location has the same name, address and coords
 *       500:
 *         description: The database failed
 */
router.patch(
	"/",
	asyncHandler(async (req: Request, res: Response) => {
		await locationsController.updateLocation(req, res);
	}),
);

export default router;
