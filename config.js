// Orbit Chat standalone loader configuration.
// Change ORBIT_NETWORK to "mainnet" only after publishing the app on Xahau mainnet
// and filling in networks.mainnet.appAccount below.
const ORBIT_NETWORK = "mainnet";

const ORBIT_CONFIG = {
  network: ORBIT_NETWORK,
  networks: {
    testnet: {
      networkId: 21338,
      appAccount: "rfCHSAhE7pS47e7Gg4wHyAQFuhBvrHbLHo",
      endpoints: [
        "https://xahau-test.net",
        "https://rpc.xahau-test.net",
        "wss://xahau-test.net"
      ]
    },
    mainnet: {
      networkId: 21337,
      appAccount: "roRBitK2QzXpuVsHsMgyZ5UbLp2pQAaBf",
      endpoints: [
        "https://xahau.network",
        "https://xahau.org",
        "wss://xahau.network"
      ]
    }
  }
};
