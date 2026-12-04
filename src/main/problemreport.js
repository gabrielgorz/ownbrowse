const COMPOSER = "https://github.com/gabrielgorz/ownbrowse/issues/new";

function issueUrl(body) {
  const url = new URL(COMPOSER);
  url.searchParams.set("body", body);
  return url.href;
}

function problemReportUrl(version, osName, osVersion, architecture) {
  return issueUrl(`Ownbrowse version: ${version}\nOS: ${osName} ${osVersion}\nArchitecture: ${architecture}`);
}

function improvementUrl(tr = text => text) {
  return issueUrl([
    "Request type: Improvement",
    tr("What are you trying to achieve?"),
    tr("What is your current workaround?"),
    tr("What outcome would you like?"),
  ].join("\n\n"));
}

module.exports = { problemReportUrl, improvementUrl };
