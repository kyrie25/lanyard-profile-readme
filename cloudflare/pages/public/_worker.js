const ingress = {
  fetch(request, env) {
    return env.LANYARD.fetch(request);
  },
};

export default ingress;
