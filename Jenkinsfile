pipeline {
  agent any
  stages {
    stage('Dependencies') {
      steps { sh 'npm ci' }
    }
    stage('Integration tests') {
      steps { sh 'npm test' }
    }
    stage('Image') {
      steps { sh 'docker build -t sklad-mvp:local .' }
    }
  }
}
