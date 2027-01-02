const { accountHosts, describeRoutes } = require('./service/forms.mjs')
const { createRoutes } = require('./service/server.mjs')

module.exports = {
  accountHosts,
  activate(context) {
    context.http.mount(config => describeRoutes(createRoutes(config)))
  }
}
