const { createApp } = require("./app");

const app = createApp();
const port = Number(process.env.PORT) || 8080;

app.listen({ port, host: "0.0.0.0" })
  .then(address => console.log(`Factory interlock backend listening at ${address}`))
  .catch(error => {
    console.error(error);
    process.exit(1);
  });
