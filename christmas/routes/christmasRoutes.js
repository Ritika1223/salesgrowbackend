const express = require("express");
const christmas = require("../controllers/christmasController");

const router = express.Router();

router.get("/status", christmas.status);
router.get("/list", christmas.list);
router.post("/draw", christmas.draw);

module.exports = router;
