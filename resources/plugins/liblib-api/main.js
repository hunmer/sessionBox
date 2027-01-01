const { describe } = require('../_shared/http-forms.cjs')
const { createRoutes } = require('./service/server.mjs')

const accountHosts = ['liblib.tv']
module.exports = {
  accountHosts,
  activate(context) {
    context.http.mount(config => describe(createRoutes(config), {}, accountHosts))
  }
}
