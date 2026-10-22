import express, { type NextFunction, type Request, type Response } from "express";
import { orders } from "./orders";

const app = express();

app.use(express.json());
app.use("/orders", orders);

app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
  res.status(500).json({ error: "Something went wrong" });
});

app.listen(3000, () => console.log("listening on 3000"));
