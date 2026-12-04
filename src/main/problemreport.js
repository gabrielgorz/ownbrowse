function problemReportUrl(version, osName, osVersion, architecture) {
  const url = new URL("https://github.com/gabrielgorz/ownbrowse/issues/new");
  url.searchParams.set("body", `Ownbrowse version: ${version}\nOS: ${osName} ${osVersion}\nArchitecture: ${architecture}`);
  return url.href;
}

module.exports = { problemReportUrl };
