import { z } from "zod";

// The app and the website draw the map from this value, and the database
// column is Json, so only this schema stops a wrong point. The website sent
// (0, 0) when the user marked no point on the map (website #43). No place of
// the project is at that point.
export const coordsSchema = z
	.object({
		latitude: z.number().min(-90).max(90),
		longitude: z.number().min(-180).max(180),
	})
	.refine((coords) => coords.latitude !== 0 || coords.longitude !== 0);
