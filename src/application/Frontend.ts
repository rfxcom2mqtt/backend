import { Router, Request, Response } from "express";
import expressStaticGzip from "express-static-gzip";
import fs from "fs";
import path from "path";
import serverStatic from "serve-static";
import frontend from "@rfxcom2mqtt/frontend";
import { loggerFactory } from "../utils/logger";
import { ProxyConfig } from "../utils/utils";

// @ts-ignore

const logger = loggerFactory.getLogger("API");

export default class Frontend {
  public router: Router;
  public pathStatic: string;

  getPath() {
    return this.pathStatic;
  }

  constructor() {
    this.router = Router();

    let staticFrontend;
    if (process.env.PROFILE === "development") {
      logger.debug("display local developement frontend build");
      const buildPath = "../../../frontend/build/";
      const publicFiles = path.join(__dirname, buildPath);
      fs.writeFileSync(
        path.join(publicFiles, "config.js"),
        this.getFrontEndConfig(),
        "utf8",
      );
      this.listPublicFiles(publicFiles);
      staticFrontend = serverStatic(publicFiles);
      this.pathStatic = publicFiles;
    } else {
      frontend.setConfig(this.getFrontEndConfig());
      staticFrontend = expressStaticGzip(frontend.getPath(), {
        enableBrotli: true,
        index: "index.html",
        customCompressions: [
          {
            encodingName: "deflate",
            fileExtension: "zz",
          },
        ],
        orderPreference: ["br", "gz"],
      });
      this.pathStatic = frontend.getPath();

      // Serve index.html with root-relative asset URLs made relative so the app
      // loads correctly when hosted behind a reverse proxy at a sub-path
      // (API_BASE_PATH). The proxy strips the prefix before reaching this
      // server, so relative URLs such as "config.js" resolve to /rfxcom/config.js
      // from the browser and back to /config.js here.
      const basePath = ProxyConfig.getBasePath().replace(/^\/+|\/+$/g, "");
      const indexPath = path.join(frontend.getPath(), "index.html");
      const routes = ["/"];
      if (basePath) {
        routes.push(`/${basePath}`, `/${basePath}/`);
      }
      const serveIndex = (_req: Request, res: Response): void => {
        let html = fs.readFileSync(indexPath, "utf8");
        if (basePath) {
          // Convert root-relative asset refs (/config.js, /assets/…) to relative
          // (config.js, assets/…) so they resolve under the mounted sub-path.
          html = html
            .replace(/src="\//g, 'src="')
            .replace(/href="\//g, 'href="');
        }
        res.type("text/html").send(html);
      };
      for (const route of routes) {
        this.router.get(route, serveIndex);
      }
    }
    this.router.use(staticFrontend);

    //this.router.use("/devices",staticFrontend);
    //this.router.use("/devices/*/",staticFrontend);
    //this.router.use("/settings",staticFrontend);
  }

  getFrontEndConfig() {
    // JSON.stringify keeps the config valid JS even if an env var contains
    // quotes, backslashes or newlines (raw string concatenation above could
    // break config.js and/or inject script).
    return `window.config = ${JSON.stringify({
      basePath: ProxyConfig.getBasePath(),
      publicPath: process.env.API_PUBLIC_URL ?? "",
      wsNamespace: ProxyConfig.getSocketNamespace(),
    })};`;
  }

  listPublicFiles(directoryPath: string) {
    fs.readdir(directoryPath, function (err, files) {
      //handling error
      if (err) {
        return logger.info("Unable to scan directory: " + err);
      }
      //listing all files using forEach
      files.forEach(function (file) {
        // Do whatever you want to do with the file
        logger.debug(file);
      });
    });
  }
}
