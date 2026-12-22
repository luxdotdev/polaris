/** Proxies as the app starts them, with the ports whose proxy has closed recorded. */
import { type ProxyServer, type ProxyServerOptions, startProxyServer } from "./server.ts";

export const recordedProxies = () => {
  const closed = new Set<number>();

  return {
    /** Ports whose proxy let go; binding one instead would race the other processes here. */
    closed,
    startProxy: async <R>(options: ProxyServerOptions<R>): Promise<ProxyServer> => {
      const server = await startProxyServer(options);

      // The system may hand out a closed proxy's port again.
      closed.delete(server.port);

      return {
        ...server,
        close: async () => {
          await server.close();
          closed.add(server.port);
        },
      };
    },
  };
};
