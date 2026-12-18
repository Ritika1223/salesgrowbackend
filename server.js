require('dotenv').config();

const http = require('http');
const app = require('./app');
const connectDB = require('./config/db');
const { initSocket } = require('./socket');

const chatRoutes = require("./routes/chatRoutes");
const authRoutes = require("./routes/authRoutes");
const stickerRoutes = require("./routes/stickerRoutes");
const packageRoutes = require("./routes/packageRoutes");
const activityRoutes = require("./routes/activityRoute");
const adminRoutes = require("./routes/adminRoutes")
const projectPdfRoutes = require("./routes/projectPdfRoutes");
const christmasRoutes = require("./christmas/routes/christmasRoutes");
const {startCron} = require("./cron/poolCron");
const { endIdleHostLives } = require("./controllers/liveController");
const { trimAllPrivateThreads } = require("./controllers/chatController");

app.use("/api/auth", authRoutes);
app.use("/api/chat", chatRoutes);
app.use("/api", stickerRoutes);
app.use("/api/plans", packageRoutes);
app.use("/api/", activityRoutes);
app.use("/api/project-pdfs", projectPdfRoutes);
app.use("/api/admin", adminRoutes);
app.use("/api/christmas", christmasRoutes);

startCron();

const PORT = process.env.PORT || 5000;

connectDB().then(() => {
  trimAllPrivateThreads().catch((err) => {
    console.error("Direct message cleanup failed:", err.message);
  });

  setInterval(() => {
    endIdleHostLives().catch((err) => {
      console.error("Idle live sweep failed:", err.message);
    });
  }, 60 * 1000);

  const server = http.createServer(app);
  initSocket(server);
  server.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
  });
});
